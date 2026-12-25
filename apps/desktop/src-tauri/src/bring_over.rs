// Bring a library over from the other app of the family (MOD-4): copy its app data folder into
// a stage, then rewrite, migrate and check the staged database on a spare port. The other app's
// folders are only read; the library itself is never touched. The switch (MOD4-06) moves the
// stage into place. Every phase is recorded in bring-over.json, so a quit or crash resumes.
use crate::fsutil::{self, clone_tree, clone_tree_fits};
use crate::pg_upgrade::{self, Servers};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf, MAIN_SEPARATOR};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewWindow};

const STATE_FILE: &str = "bring-over.json";
const WORK_DIR: &str = "bring-over";
const STAGE: &str = "stage";
const STAGE_CACHE: &str = "stage-cache";
const DB_NAME: &str = "lifer";
const MB: u64 = 1024 * 1024;

// The app a library comes from: Beaver brings Lifer's over (Move back, MOD4-06, the reverse).
const OTHER_ID: &str = if cfg!(feature = "beaver") {
    "app.lifer.desktop"
} else {
    "app.lifer.beaver"
};
const OTHER_NAME: &str = if cfg!(feature = "beaver") {
    "Lifer"
} else {
    "Beaver"
};
const OTHER_SETTINGS_DIR: &str = if cfg!(feature = "beaver") {
    ".lifer"
} else {
    ".beaver"
};

// Compared when migrations ran on the copy (a table can't be expected to keep its exact count
// through a migration that reshapes it, but these must).
const CORE_TABLES: [&str; 9] = [
    "captures_all",
    "photos",
    "originals",
    "albums",
    "album_captures",
    "trips",
    "user_species",
    "api_keys",
    "storage_volumes",
];

// ---- What is copied --------------------------------------------------------------------------

/// Items of an app data folder (relative paths, `/` between levels) and whether a bring-over
/// copies them. Anything not listed is copied, so a folder added later comes along by default;
/// add each new name here (the fixture test fails on an unlisted one).
const COPIED: &[&str] = &[
    "app-data",
    "desktop-config.json",
    "window-state.json",
    "companion.json",
    "companion-cert.pem",
    "companion-key.pem",
    "plugins",
    "plugin-approvals.json",
    "plugin-handoffs.json",
    "preview-cache.json",
    "app-data/postgres-data",
    "app-data/postgres-password",
    "app-data/postgres-password.pending",
    "app-data/secrets",
    "app-data/server-link.json",
    "app-data/server-link-revokes.json",
    "app-data/thumb",
    "app-data/display",
    "app-data/medium",
    "app-data/large",
    "app-data/card",
    "app-data/full",
    "app-data/hdr",
    "app-data/phone",
    "app-data/square",
    "app-data/video-preview",
    "app-data/cover-clip",
    "app-data/reference-thumb",
    "app-data/reference-display",
    "app-data/reference-gallery-thumb",
    "app-data/reference-gallery-display",
    "app-data/maps",
    "app-data/uploads",
    "app-data/library-incoming",
    "app-data/app-imports",
    "app-data/publish-photos",
    "app-data/photo-store-index.json.gz",
    "app-data/trip-file-move.json",
    "app-data/lightroom-undo.json",
];
// Pids, pre-update dumps, downloads and caches that come again, upgrade work, this job's own
// files and earlier backups.
const SKIPPED: &[&str] = &[
    "api.pid",
    "downloads",
    "handed-over.json",
    "app-data/bring-over.json",
    "app-data/bring-over",
    "app-data/library-backups",
    "app-data/database-backups",
    "app-data/catalog-downloads",
    "app-data/crash-reports",
    "app-data/postgres-upgrade.json",
    "app-data/postgres-upgrade-work",
    "app-data/postgres-data.upgrading",
    "app-data/postgres-previous",
    "app-data/models",
    "app-data/gpu-runtime",
    "app-data/acceleration.json",
];

fn skipped_by_pattern(rel: &str) -> bool {
    let Some(name) = rel.strip_prefix("app-data/") else {
        return false;
    };
    (name.starts_with("pack-") && name.ends_with("-cache.json"))
        || name.starts_with("postgres-data.pg")
}

/// Some(true) copied, Some(false) skipped, None not listed (copied, but a test catches it).
fn classify(rel: &str) -> Option<bool> {
    if SKIPPED.contains(&rel) || skipped_by_pattern(rel) {
        Some(false)
    } else if COPIED.contains(&rel) {
        Some(true)
    } else {
        None
    }
}

// The top two levels of an app data folder, as classify() takes them.
fn items(root: &Path) -> Vec<String> {
    let names = |dir: &Path| -> Vec<String> {
        std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect()
    };
    let mut out = names(root);
    out.extend(
        names(&root.join("app-data"))
            .into_iter()
            .map(|n| format!("app-data/{n}")),
    );
    out
}

/// The paths `clone_tree` leaves out of a copy of `root`: the skip list, and the library folder
/// when it sits inside the app data folder (older installs), since originals never move.
fn skip_list(root: &Path, library: Option<&Path>) -> Vec<String> {
    let mut skip: Vec<String> = items(root)
        .into_iter()
        .filter(|rel| classify(rel) == Some(false))
        .collect();
    if let Some(rel) = library.and_then(|lib| lib.strip_prefix(root).ok()) {
        skip.push(rel.to_string_lossy().replace('\\', "/"));
    }
    skip
}

// ---- State -----------------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Phase {
    // Filling the stage. A rerun starts the copy again unless the stage is complete.
    Copying,
    // Rewriting, migrating and checking the staged database.
    Verifying,
    // The stage is whole and checked: the switch (MOD4-06) can take it.
    Ready,
    Failed,
}

/// What the staged database held before any change, kept so a resumed check compares against it
/// rather than against a half-migrated copy.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
struct Baseline {
    counts: BTreeMap<String, i64>,
    captures: String,
    instance_id: String,
    originals: serde_json::Value,
    migrations: i64,
    // The rewrite ran (it is one transaction, so it either did or didn't).
    rewritten: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct State {
    phase: Phase,
    // The other app's data folder and library folder, as they were when the copy was made.
    source: PathBuf,
    library_folder: Option<PathBuf>,
    // SHA-256 of the source's global/pg_control at copy time: it changes whenever that
    // database is started or stopped, so a different one means the stage is stale.
    pg_control: Option<String>,
    cloned: bool,
    bytes_total: u64,
    baseline: Option<Baseline>,
    error: Option<String>,
}

/// Everything the job reads and writes, so tests can run it on temp folders.
pub(crate) struct Job {
    /// The other app's data folder (read only).
    source: PathBuf,
    /// This app's data folder.
    target: PathBuf,
    /// The other app's API settings.json (`~/.lifer/settings.json`), read only.
    source_settings: Option<PathBuf>,
    /// The other app's models cache (read only).
    source_cache: Option<PathBuf>,
    /// The PostgreSQL install that runs the staged database.
    install: Option<PathBuf>,
    pg_major: u32,
}

impl Job {
    fn work(&self) -> PathBuf {
        self.target.join("app-data").join(WORK_DIR)
    }
    fn stage(&self) -> PathBuf {
        self.work().join(STAGE)
    }
    fn state_path(&self) -> PathBuf {
        self.target.join("app-data").join(STATE_FILE)
    }
    fn read_state(&self) -> Option<State> {
        serde_json::from_str(&std::fs::read_to_string(self.state_path()).ok()?).ok()
    }
    fn write_state(&self, state: &State) -> Result<(), String> {
        let json = serde_json::to_vec_pretty(state).map_err(|e| e.to_string())?;
        fsutil::write_atomic(&self.state_path(), &json, None)
            .map_err(|_| "Couldn't save the bring-over's progress. Try again.".to_string())
    }
    fn source_data(&self) -> PathBuf {
        self.source.join("app-data").join("postgres-data")
    }
    fn source_pg_control(&self) -> Option<String> {
        crate::embedded_db::sha256_file(&self.source_data().join("global").join("pg_control")).ok()
    }
}

// ---- Find ------------------------------------------------------------------------------------

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Found {
    library_folder: Option<PathBuf>,
    bytes: u64,
    clone: bool,
    free_bytes: Option<u64>,
    remote: bool,
    blocked: Option<&'static str>,
}

fn library_folder(source: &Path, config: &crate::store::DesktopConfig) -> Option<PathBuf> {
    config
        .data_dir
        .clone()
        .or_else(|| config.last_local_data_dir.clone())
        .map(PathBuf::from)
        .or_else(|| Some(source.join("data")).filter(|d| d.is_dir()))
}

// A library move the other app hasn't finished (localSettings.ts `migration`).
fn moving(settings: Option<&Path>) -> bool {
    settings
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .is_some_and(|s| !s["migration"].is_null())
}

fn find(job: &Job) -> Option<Found> {
    let config = crate::store::read_config(&job.source)?;
    // Already handed over: there is nothing left to bring.
    if crate::handover::read(&job.source).is_some() {
        return None;
    }
    let major = pg_upgrade::data_major(&job.source_data());
    let remote = config.mode.as_deref() == Some("remote");
    if major.is_none() && !remote {
        return None;
    }
    let library = library_folder(&job.source, &config);
    let skip = skip_list(&job.source, library.as_deref());
    let skip: Vec<&str> = skip.iter().map(String::as_str).collect();
    let _ = std::fs::create_dir_all(job.work());
    let (needed, free, bytes) = clone_tree_fits(&job.source, &job.work(), &skip);
    // Room for the migrations' own writes on top of the copy.
    let room = free.is_none_or(|f| f >= needed + 256 * MB);
    let blocked = if job.source.join("app-data/postgres-upgrade.json").exists() {
        Some("updating")
    } else if moving(job.source_settings.as_deref()) {
        Some("moving")
    } else if major.is_some_and(|m| m > job.pg_major) {
        Some("newer")
    } else if major.is_some_and(|m| m < job.pg_major) {
        Some("older-database")
    } else if !room {
        Some("no-room")
    } else {
        None
    };
    Some(Found {
        library_folder: library,
        bytes,
        clone: needed == 0,
        free_bytes: free,
        remote,
        blocked,
    })
}

fn blocked_message(reason: &str) -> String {
    match reason {
        "updating" => format!("Open {OTHER_NAME} once to finish its update, then try again."),
        "moving" => format!("Open {OTHER_NAME} once to finish moving its library, then try again."),
        "newer" | "older-database" => {
            format!("Update {OTHER_NAME} and open it once, then try again.")
        }
        _ => "There isn't enough free disk space. Free up some space and try again.".into(),
    }
}

// ---- Progress --------------------------------------------------------------------------------

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    phase: &'static str,
    fraction: f64,
    bytes_done: u64,
    bytes_total: u64,
    error: Option<String>,
    summary: Option<serde_json::Value>,
}

static RUNNING: AtomicBool = AtomicBool::new(false);
static CANCEL: AtomicBool = AtomicBool::new(false);
static LIVE: Mutex<Option<Status>> = Mutex::new(None);

fn set_live(phase: &'static str, done: u64, total: u64) {
    let fraction = if total == 0 {
        0.0
    } else {
        done as f64 / total as f64
    };
    let mut live = crate::api::lock(&LIVE);
    // The setup page (Beaver with no library yet) shows it too; a no-op on any other page.
    let step = live
        .as_ref()
        .map(|s| (s.phase, (s.fraction * 100.0) as u32));
    if step != Some((phase, (fraction * 100.0) as u32)) {
        let label = if phase == "copying" {
            format!("Copying your {OTHER_NAME} library…")
        } else {
            "Checking the copy…".to_string()
        };
        pg_upgrade::report_setup(&label, fraction);
    }
    *live = Some(Status {
        phase,
        fraction,
        bytes_done: done,
        bytes_total: total,
        ..Default::default()
    });
}

fn status(job: &Job) -> Status {
    if RUNNING.load(Ordering::SeqCst) {
        if let Some(live) = crate::api::lock(&LIVE).clone() {
            return live;
        }
    }
    match job.read_state() {
        Some(State {
            phase: Phase::Ready,
            bytes_total,
            ..
        }) => Status {
            phase: "ready",
            fraction: 1.0,
            bytes_done: bytes_total,
            bytes_total,
            ..Default::default()
        },
        Some(State {
            phase: Phase::Failed,
            error,
            ..
        }) => Status {
            phase: "failed",
            error,
            ..Default::default()
        },
        // Nothing, or a run a quit interrupted: Start resumes it.
        _ => Status {
            phase: "idle",
            ..Default::default()
        },
    }
}

fn cancelled() -> Result<(), String> {
    if CANCEL.load(Ordering::SeqCst) {
        Err("cancelled".into())
    } else {
        Ok(())
    }
}

// ---- The job ---------------------------------------------------------------------------------

/// Runs the database migrations on a URL; `Err(api::NEWER_LIBRARY)` when the library is newer
/// than this app.
type Migrate<'a> = &'a dyn Fn(&str) -> Result<(), String>;

/// Copies, rewrites, migrates and checks, resuming from bring-over.json; ends at Ready or with a
/// plain-words error (recorded as Failed, the stage kept for a retry). A cancel removes the
/// stage and the record.
fn run(job: &Job, migrate: Migrate) -> Result<(), String> {
    let result = run_steps(job, migrate);
    if result.is_err() && CANCEL.load(Ordering::SeqCst) {
        // Only this job's own folder and record; never the source.
        let _ = fsutil::remove_tree(&job.work());
        let _ = std::fs::remove_file(job.state_path());
        return Err("cancelled".into());
    }
    if let Err(error) = &result {
        let mut state = job.read_state().unwrap_or(State {
            phase: Phase::Failed,
            source: job.source.clone(),
            library_folder: None,
            pg_control: None,
            cloned: false,
            bytes_total: 0,
            baseline: None,
            error: None,
        });
        state.phase = Phase::Failed;
        state.error = Some(error.clone());
        let _ = job.write_state(&state);
    }
    result
}

fn run_steps(job: &Job, migrate: Migrate) -> Result<(), String> {
    let previous = job.read_state();
    // Ready stays ready while the source is unchanged; opened since, it is copied again.
    if previous
        .as_ref()
        .is_some_and(|s| s.phase == Phase::Ready && s.pg_control == job.source_pg_control())
    {
        return Ok(());
    }
    let found = find(job).ok_or(format!("{OTHER_NAME}'s library isn't on this computer."))?;
    if let Some(reason) = found.blocked {
        return Err(blocked_message(reason));
    }
    stop_source_database(job)?;
    let pg_control = job.source_pg_control();
    let stage = job.stage();
    // A complete stage of the same, unchanged source is kept: a resume never copies twice.
    let reuse = previous
        .as_ref()
        .filter(|s| stage.is_dir() && s.source == job.source && s.pg_control == pg_control);
    let mut state = match reuse {
        Some(state) => state.clone(),
        None => {
            let mut state = State {
                phase: Phase::Copying,
                source: job.source.clone(),
                library_folder: found.library_folder.clone(),
                pg_control,
                cloned: found.clone,
                bytes_total: found.bytes,
                baseline: None,
                error: None,
            };
            job.write_state(&state)?;
            copy(job, &state)?;
            state.phase = Phase::Verifying;
            state
        }
    };
    state.phase = Phase::Verifying;
    state.error = None;
    job.write_state(&state)?;
    set_live("checking", 0, 1);
    if stage.join("app-data/postgres-data/PG_VERSION").exists() {
        check_database(job, &mut state, migrate)?;
    }
    state.phase = Phase::Ready;
    job.write_state(&state)?;
    set_live("checking", 1, 1);
    Ok(())
}

// The family lock keeps the other app closed, but a crash can leave its Postgres running: stop
// it (as embedded_db does for its own) before copying a folder it could still be writing.
fn stop_source_database(job: &Job) -> Result<(), String> {
    let data = job.source_data();
    crate::embedded_db::clear_stale_lock_if_dead(&data);
    if !data.join("postmaster.pid").exists() {
        return Ok(());
    }
    let open =
        || format!("{OTHER_NAME}'s database is still open. Quit {OTHER_NAME} and try again.");
    let bin = job.install.as_ref().ok_or_else(open)?.join("bin");
    if pg_upgrade::stop_server(&bin, &data) {
        return Ok(());
    }
    // pg_ctl status exits 3 for "no server running" (a stale lock on Windows).
    let status = pg_upgrade::command(&bin.join(exe("pg_ctl")))
        .arg("status")
        .arg("-D")
        .arg(&data)
        .status();
    if status.is_ok_and(|s| s.code() == Some(3)) {
        Ok(())
    } else {
        Err(open())
    }
}

fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

fn copy(job: &Job, state: &State) -> Result<(), String> {
    let work = job.work();
    fsutil::remove_tree(&job.stage()).map_err(|_| "Couldn't clear an earlier copy. Try again.")?;
    fsutil::remove_tree(&work.join(STAGE_CACHE))
        .map_err(|_| "Couldn't clear an earlier copy. Try again.")?;
    std::fs::create_dir_all(&work).map_err(|_| "Couldn't start the copy. Try again.")?;
    let skip = skip_list(&job.source, state.library_folder.as_deref());
    let skip: Vec<&str> = skip.iter().map(String::as_str).collect();
    // The models come along only when there's room after the copy: they download again.
    let cache = job
        .source_cache
        .as_ref()
        .filter(|c| c.is_dir())
        .and_then(|c| {
            let (needed, free, bytes) = clone_tree_fits(c, &work, &[]);
            let copy_needs = if state.cloned { 0 } else { state.bytes_total };
            free.is_none_or(|f| f >= copy_needs + needed + 512 * MB)
                .then_some((c, bytes))
        });
    let total = state.bytes_total + cache.map_or(0, |(_, b)| b);
    set_live("copying", 0, total);
    clone_tree(
        &job.source,
        &job.stage(),
        &skip,
        |done, _| set_live("copying", done, total),
        &CANCEL,
    )
    .map_err(|e| {
        eprintln!("[bring_over] copy: {e}");
        if e == "cancelled" {
            e
        } else {
            format!("Couldn't copy your {OTHER_NAME} library ({e}). Try again.")
        }
    })?;
    if let Some((cache, _)) = cache {
        let base = state.bytes_total;
        let copied = clone_tree(
            cache,
            &work.join(STAGE_CACHE),
            &[],
            |done, _| set_live("copying", base + done, total),
            &CANCEL,
        );
        cancelled()?;
        if let Err(e) = copied {
            eprintln!("[bring_over] the models weren't copied, they download again: {e}");
        }
    }
    Ok(())
}

// ---- The staged database ---------------------------------------------------------------------

fn prefix(path: &Path) -> String {
    format!("{}{MAIN_SEPARATOR}", path.to_string_lossy())
}

// A SQL string literal (standard_conforming_strings is on, so only quotes need doubling).
fn literal(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

/// The other app's data folder prefix, this app's, and the library folder's when it sits inside
/// the other's data folder (paths under it are originals, never rewritten).
struct Rewrite {
    old: String,
    new: String,
    keep: String,
}

impl Rewrite {
    fn new(job: &Job, library: Option<&Path>) -> Self {
        let old = prefix(&job.source);
        let keep = library
            .map(prefix)
            .filter(|lib| lib.starts_with(&old))
            .unwrap_or_default();
        Rewrite {
            old,
            new: prefix(&job.target),
            keep,
        }
    }

    fn apply(&self, value: &str) -> String {
        match value.strip_prefix(&self.old) {
            Some(rest) if self.keep.is_empty() || !value.starts_with(&self.keep) => {
                format!("{}{rest}", self.new)
            }
            _ => value.to_string(),
        }
    }

    // Sets the three values for the session, so the SQL below carries no path text.
    fn settings(&self) -> String {
        format!(
            "SET standard_conforming_strings = on; SELECT set_config('bring_over.old', {}, false), set_config('bring_over.new', {}, false), set_config('bring_over.keep', {}, false);",
            literal(&self.old),
            literal(&self.new),
            literal(&self.keep)
        )
    }
}

// Every writable text column of every table, so a column added later is covered. starts_with,
// not LIKE: `_` and `\` in a folder name are LIKE wildcards and escapes.
const TEXT_COLUMNS: &str = "SELECT c.table_name, c.column_name FROM information_schema.columns c \
    JOIN information_schema.tables t USING (table_schema, table_name) \
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' \
    AND c.data_type IN ('text', 'character varying') AND c.is_generated = 'NEVER'";
const MATCHES: &str = "starts_with(%I, $1) AND NOT ($3 <> '''' AND starts_with(%I, $3))";

fn rewrite_sql(rewrite: &Rewrite) -> String {
    // Replica role: no triggers, so no updated_at bump sends every photo to a linked server.
    format!(
        "{} SET session_replication_role = replica; DO $bo$ DECLARE r record; BEGIN FOR r IN {TEXT_COLUMNS} LOOP \
         EXECUTE format('UPDATE public.%I SET %I = $2 || substr(%I, length($1) + 1) WHERE {MATCHES}', \
         r.table_name, r.column_name, r.column_name, r.column_name, r.column_name) \
         USING current_setting('bring_over.old'), current_setting('bring_over.new'), current_setting('bring_over.keep'); \
         END LOOP; END $bo$;",
        rewrite.settings()
    )
}

// Fails naming the first table and column that still holds the old prefix.
fn leftover_sql(rewrite: &Rewrite) -> String {
    format!(
        "{} DO $bo$ DECLARE r record; n bigint; BEGIN FOR r IN {TEXT_COLUMNS} LOOP \
         EXECUTE format('SELECT count(*) FROM public.%I WHERE {MATCHES}', r.table_name, r.column_name, r.column_name) \
         INTO n USING current_setting('bring_over.old'), current_setting('bring_over.new'), current_setting('bring_over.keep'); \
         IF n > 0 THEN RAISE EXCEPTION 'old paths left in %.%', r.table_name, r.column_name; END IF; \
         END LOOP; END $bo$;",
        rewrite.settings()
    )
}

// Row counts of every table with a user_id or a foreign key to captures_all.
const COUNTS: &str = "SELECT coalesce(json_object_agg(t, (xpath('/row/n/text()', \
    query_to_xml(format('SELECT count(*) AS n FROM public.%I', t), false, true, '')))[1]::text::bigint), '{}') FROM ( \
    SELECT c.table_name::text AS t FROM information_schema.columns c \
    JOIN information_schema.tables tb USING (table_schema, table_name) \
    WHERE c.table_schema = 'public' AND tb.table_type = 'BASE TABLE' AND c.column_name = 'user_id' \
    UNION SELECT cl.relname::text FROM pg_constraint k JOIN pg_class cl ON cl.oid = k.conrelid \
    WHERE k.contype = 'f' AND k.confrelid = to_regclass('public.captures_all')) s";
// The MOD-1 guard: which photos the Wildlife view shows.
const CAPTURES: &str =
    "SELECT count(*) || ':' || coalesce(md5(string_agg(id::text, ',' ORDER BY id)), '') FROM captures";
const INSTANCE: &str =
    "SELECT coalesce((SELECT value #>> '{}' FROM install_settings WHERE key = 'instance_id'), '')";
const ORIGINALS: &str = "SELECT coalesce(json_agg(o ORDER BY o.id), '[]') FROM \
    (SELECT id, ref, volume_id, volume_relative_path FROM originals ORDER BY id LIMIT 200) o";
const MIGRATIONS: &str = "SELECT count(*) FROM schema_migrations";
const THUMBS: &str = "SELECT coalesce(json_agg(thumb_path), '[]') FROM \
    (SELECT thumb_path FROM photos WHERE thumb_path IS NOT NULL ORDER BY random() LIMIT 200) p";

fn check_database(job: &Job, state: &mut State, migrate: Migrate) -> Result<(), String> {
    let install = job
        .install
        .as_ref()
        .ok_or("This build of the app can't bring a library over.")?;
    let bin = install.join("bin");
    let stage = job.stage();
    let data = stage.join("app-data").join("postgres-data");
    let work = job.work().join("logs");
    std::fs::create_dir_all(&work).map_err(|_| "Couldn't check the copy. Try again.")?;
    let mut servers = Servers {
        old_bin: bin.clone(),
        new_bin: bin.clone(),
        socket_dir: None,
        old_port: 0,
        new_port: pg_upgrade::free_port()?,
        work,
        password: String::new(),
    };
    crate::embedded_db::clear_stale_lock_if_dead(&data);
    servers
        .start(&bin, &data, servers.new_port, "server.log")
        .map_err(|e| {
            eprintln!("[bring_over] start: {e}");
            "Couldn't open the copy of your library's database. Try again.".to_string()
        })?;
    let result = (|| {
        let mut signed_in = false;
        for password in crate::embedded_db::password_candidates(&stage) {
            servers.password = password;
            if servers.psql(servers.new_port, DB_NAME, "SELECT 1").is_ok() {
                signed_in = true;
                break;
            }
        }
        if !signed_in {
            return Err("Couldn't open the copy of your library's database. Try again.".into());
        }
        verify(job, state, &servers, migrate)
    })();
    pg_upgrade::stop_server(&bin, &data);
    result
}

fn verify(job: &Job, state: &mut State, servers: &Servers, migrate: Migrate) -> Result<(), String> {
    let port = servers.new_port;
    let checking = |e: String| {
        eprintln!("[bring_over] check: {e}");
        "Couldn't check the copy of your library. Try again.".to_string()
    };
    let sql = |q: &str| servers.psql(port, DB_NAME, q).map_err(checking);
    let json = |q: &str| -> Result<serde_json::Value, String> {
        serde_json::from_str(&sql(q)?).map_err(|e| checking(e.to_string()))
    };
    let int = |q: &str| -> Result<i64, String> { sql(q)?.parse().map_err(|_| checking(q.into())) };
    let rewrite = Rewrite::new(job, state.library_folder.as_deref());

    // An import still running in the other app holds files in its app data folder.
    let importing = int(&format!(
        "SELECT count(*) FROM import_jobs j WHERE j.state IN ('scanning', 'running', 'paused', 'offline') \
         AND EXISTS (SELECT 1 FROM import_job_files f WHERE f.job_id = j.id AND starts_with(f.path, {}))",
        literal(&rewrite.old)
    ))?;
    if importing > 0 {
        return Err(format!(
            "{OTHER_NAME} was importing photos. Open {OTHER_NAME}, let the import finish, then try again."
        ));
    }

    if state.baseline.is_none() {
        let counts = serde_json::from_value(json(COUNTS)?).map_err(|e| checking(e.to_string()))?;
        state.baseline = Some(Baseline {
            counts,
            captures: sql(CAPTURES)?,
            instance_id: sql(INSTANCE)?,
            originals: json(ORIGINALS)?,
            migrations: int(MIGRATIONS)?,
            rewritten: false,
        });
        job.write_state(state)?;
    }
    cancelled()?;
    if !state.baseline.as_ref().is_some_and(|b| b.rewritten) {
        sql(&rewrite_sql(&rewrite))?;
        if let Some(b) = state.baseline.as_mut() {
            b.rewritten = true;
        }
        job.write_state(state)?;
    }
    cancelled()?;

    // The source is the backup, so no pre-update dump.
    let url = format!(
        "postgres://postgres:{}@127.0.0.1:{port}/{DB_NAME}",
        servers.password
    );
    migrate(&url).map_err(|e| {
        if e == crate::api::NEWER_LIBRARY {
            format!(
                "{OTHER_NAME} is newer than {}. Update {}, then try again.",
                crate::APP_NAME,
                crate::APP_NAME
            )
        } else {
            eprintln!("[bring_over] migrations: {e}");
            "Couldn't update the copy of your library. Try again.".into()
        }
    })?;
    cancelled()?;

    let before = state.baseline.clone().unwrap_or_default();
    let counts: BTreeMap<String, i64> =
        serde_json::from_value(json(COUNTS)?).map_err(|e| checking(e.to_string()))?;
    let mismatch = |what: &str| {
        eprintln!("[bring_over] the copy differs: {what}");
        format!("The copy of your {OTHER_NAME} library didn't match it. Try again.")
    };
    if int(MIGRATIONS)? == before.migrations {
        if counts != before.counts {
            return Err(mismatch("row counts"));
        }
        if sql(CAPTURES)? != before.captures {
            return Err(mismatch("captures"));
        }
    } else {
        for table in CORE_TABLES {
            if before.counts.get(table) != counts.get(table) && before.counts.contains_key(table) {
                return Err(mismatch(table));
            }
        }
    }
    if sql(INSTANCE)? != before.instance_id {
        return Err(mismatch("instance id"));
    }
    let mut expected = before.originals.clone();
    for row in expected.as_array_mut().into_iter().flatten() {
        if let Some(r) = row["ref"].as_str().map(|r| rewrite.apply(r)) {
            row["ref"] = r.into();
        }
    }
    if json(ORIGINALS)? != expected {
        return Err(mismatch("originals"));
    }
    sql(&leftover_sql(&rewrite)).map_err(|_| mismatch("old paths"))?;
    // Each sampled thumbnail is in the copy exactly when it was in the source.
    for path in json(THUMBS)?.as_array().into_iter().flatten() {
        let Some(rel) = path.as_str().and_then(|p| p.strip_prefix(&rewrite.new)) else {
            continue;
        };
        if job.stage().join(rel).exists() != job.source.join(rel).exists() {
            return Err(mismatch("thumbnails"));
        }
    }
    Ok(())
}

// ---- Commands --------------------------------------------------------------------------------

fn job_for(app: &AppHandle) -> Option<Job> {
    let paths = app.path();
    let source = crate::handover::sibling_app_data(app, OTHER_ID)?;
    let source_cache = paths
        .app_cache_dir()
        .ok()
        .and_then(|c| Some(c.parent()?.join(OTHER_ID)));
    Some(Job {
        source,
        target: crate::app_data_dir(app),
        source_settings: paths
            .home_dir()
            .ok()
            .map(|h| h.join(OTHER_SETTINGS_DIR).join("settings.json")),
        source_cache,
        install: crate::embedded_db::bundled_installation(&crate::api::resources_root(app)),
        pg_major: pg_upgrade::BUNDLED_PG_MAJOR,
    })
}

fn allowed(window: &WebviewWindow) -> Result<(), String> {
    if crate::security::is_app_page(window) {
        Ok(())
    } else {
        Err("Not allowed from this page.".into())
    }
}

/// The other app's library on this computer, ready to bring over (Beaver only), or None.
#[tauri::command]
pub(crate) fn bring_over_find(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Option<Found>, String> {
    allowed(&window)?;
    if !cfg!(feature = "beaver") {
        return Ok(None);
    }
    Ok(job_for(&app).and_then(|job| find(&job)))
}

/// Starts the job, or resumes it from where it stopped; returns at once.
#[tauri::command]
pub(crate) fn bring_over_start(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    allowed(&window)?;
    if !cfg!(feature = "beaver") {
        return Err("Not available in this app.".into());
    }
    let job = job_for(&app).ok_or(format!("{OTHER_NAME}'s library isn't on this computer."))?;
    if RUNNING.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    CANCEL.store(false, Ordering::SeqCst);
    *crate::api::lock(&LIVE) = None;
    std::thread::spawn(move || {
        let resources = crate::api::resources_root(&app);
        let migrate = |url: &str| {
            tauri::async_runtime::block_on(crate::api::run_migrations(&app, &resources, url, None))
        };
        if let Err(e) = run(&job, &migrate) {
            eprintln!("[bring_over] stopped: {e}");
        }
        RUNNING.store(false, Ordering::SeqCst);
    });
    Ok(())
}

#[tauri::command]
pub(crate) fn bring_over_status(window: WebviewWindow, app: AppHandle) -> Result<Status, String> {
    allowed(&window)?;
    Ok(job_for(&app).map(|job| status(&job)).unwrap_or(Status {
        phase: "idle",
        ..Default::default()
    }))
}

/// Stops the job and removes its copy. Allowed until the switch starts.
#[tauri::command]
pub(crate) fn bring_over_cancel(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    allowed(&window)?;
    CANCEL.store(true, Ordering::SeqCst);
    if RUNNING.load(Ordering::SeqCst) {
        return Ok(());
    }
    // Not running: a stopped or failed copy is cleared now.
    if let Some(job) = job_for(&app) {
        if job.read_state().is_some_and(|s| s.phase != Phase::Ready) {
            let _ = fsutil::remove_tree(&job.work());
            let _ = std::fs::remove_file(job.state_path());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        // `_` and `%` in the folder name: LIKE would treat them as wildcards.
        let dir =
            std::env::temp_dir().join(format!("lifer_bring%over-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn touch(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"x").unwrap();
    }

    fn job_in(dir: &Path, major: u32) -> Job {
        Job {
            source: dir.join("app.lifer.desktop"),
            target: dir.join("app.lifer.beaver"),
            source_settings: Some(dir.join("home/.lifer/settings.json")),
            source_cache: Some(dir.join("cache/app.lifer.desktop")),
            install: std::env::var_os("LIFER_BRING_OVER_PG").map(PathBuf::from),
            pg_major: major,
        }
    }

    // What the apps write into an app data folder today. A new item the code starts writing
    // belongs here and in COPIED or SKIPPED.
    const FIXTURE: &[&str] = &[
        "desktop-config.json",
        "window-state.json",
        "companion.json",
        "companion-cert.pem",
        "companion-key.pem",
        "plugins/com.example.app.json",
        "plugin-approvals.json",
        "plugin-handoffs.json",
        "preview-cache.json",
        "api.pid",
        "downloads/apps/x.dmg",
        "app-data/postgres-data/PG_VERSION",
        "app-data/postgres-password",
        "app-data/secrets",
        "app-data/server-link.json",
        "app-data/thumb/1.webp",
        "app-data/display/1.webp",
        "app-data/medium/1.webp",
        "app-data/card/1.webp",
        "app-data/full/1.webp",
        "app-data/hdr/1.jpg",
        "app-data/phone/1.webp",
        "app-data/square/1.webp",
        "app-data/video-preview/1.mp4",
        "app-data/cover-clip/1.mp4",
        "app-data/reference-thumb/1.webp",
        "app-data/reference-display/1.webp",
        "app-data/reference-gallery-thumb/1.webp",
        "app-data/reference-gallery-display/1.webp",
        "app-data/maps/world-z8.pmtiles",
        "app-data/uploads/x",
        "app-data/library-incoming/2026/bird.jpg",
        "app-data/app-imports/batch/a.jpg",
        "app-data/publish-photos/x",
        "app-data/photo-store-index.json.gz",
        "app-data/trip-file-move.json",
        "app-data/lightroom-undo.json",
        "app-data/database-backups/before-249.dump",
        "app-data/catalog-downloads/x",
        "app-data/crash-reports/x",
        "app-data/pack-index-cache.json",
        "app-data/pack-photo-sizes-cache.json",
        "app-data/postgres-data.pg17-backup/PG_VERSION",
        "app-data/library-backups/x",
    ];

    fn unlisted(root: &Path) -> Vec<String> {
        items(root)
            .into_iter()
            .filter(|rel| classify(rel).is_none())
            .collect()
    }

    #[test]
    fn every_item_of_an_app_data_folder_is_copied_or_skipped_on_purpose() {
        let dir = scratch("items");
        let root = dir.join("app.lifer.desktop");
        for rel in FIXTURE {
            touch(&root.join(rel));
        }
        assert_eq!(unlisted(&root), Vec::<String>::new());
        // A new item fails until it is listed.
        touch(&root.join("app-data/something-new/x"));
        assert_eq!(unlisted(&root), vec!["app-data/something-new".to_string()]);

        let skip = skip_list(&root, Some(&root.join("data")));
        for rel in [
            "api.pid",
            "downloads",
            "app-data/database-backups",
            "app-data/pack-index-cache.json",
            "app-data/postgres-data.pg17-backup",
            "data",
        ] {
            assert!(skip.contains(&rel.to_string()), "{rel} is skipped");
        }
        assert!(!skip
            .iter()
            .any(|s| s == "app-data/thumb" || s == "app-data/secrets"));
        // A library outside the app data folder isn't the copy's business.
        assert!(
            !skip_list(&root, Some(Path::new("/Volumes/Archive A/Family Trips")))
                .iter()
                .any(|s| s.contains("Family"))
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn find_says_why_it_is_blocked() {
        let dir = scratch("find");
        let job = job_in(&dir, 18);
        assert_eq!(find(&job), None, "no other app");
        touch(&job.source.join("app-data/postgres-data/PG_VERSION"));
        assert_eq!(find(&job), None, "no desktop-config.json");
        std::fs::write(
            job.source.join("desktop-config.json"),
            r#"{"mode":"local","dataDir":"/Volumes/Archive A/Family Trips"}"#,
        )
        .unwrap();
        let blocked = |job: &Job| find(job).unwrap().blocked;

        std::fs::write(job.source.join("app-data/postgres-data/PG_VERSION"), "18\n").unwrap();
        let found = find(&job).unwrap();
        assert_eq!(found.blocked, None);
        assert_eq!(
            found.library_folder,
            Some(PathBuf::from("/Volumes/Archive A/Family Trips"))
        );
        assert!(!found.remote);

        std::fs::write(job.source.join("app-data/postgres-data/PG_VERSION"), "17\n").unwrap();
        assert_eq!(blocked(&job), Some("older-database"));
        std::fs::write(job.source.join("app-data/postgres-data/PG_VERSION"), "19\n").unwrap();
        assert_eq!(blocked(&job), Some("newer"));
        std::fs::write(job.source.join("app-data/postgres-data/PG_VERSION"), "18\n").unwrap();

        touch(job.source_settings.as_ref().unwrap());
        std::fs::write(
            job.source_settings.as_ref().unwrap(),
            r#"{"migration":{"to":"/x"}}"#,
        )
        .unwrap();
        assert_eq!(blocked(&job), Some("moving"));
        std::fs::write(
            job.source_settings.as_ref().unwrap(),
            r#"{"migration":null}"#,
        )
        .unwrap();
        assert_eq!(blocked(&job), None);

        touch(&job.source.join("app-data/postgres-upgrade.json"));
        assert_eq!(blocked(&job), Some("updating"));
        std::fs::remove_file(job.source.join("app-data/postgres-upgrade.json")).unwrap();

        crate::handover::write(&job.source, &Default::default()).unwrap();
        assert_eq!(find(&job), None, "already handed over");
        crate::handover::clear(&job.source).unwrap();

        // A server-linked install with no database of its own.
        std::fs::remove_dir_all(job.source.join("app-data/postgres-data")).unwrap();
        std::fs::write(
            job.source.join("desktop-config.json"),
            r#"{"mode":"remote","serverUrl":"https://nas.example"}"#,
        )
        .unwrap();
        let found = find(&job).unwrap();
        assert!(found.remote && found.blocked.is_none() && found.library_folder.is_none());
        assert!(
            !job.source.join("app-data/bring-over").exists(),
            "find never writes the source"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_rewrite_keeps_the_library_and_lookalike_folders() {
        let dir = Path::new("/Users/Ana/Library/Application Support");
        let job = Job {
            source: dir.join("app.lifer.desktop"),
            target: dir.join("app.lifer.beaver"),
            source_settings: None,
            source_cache: None,
            install: None,
            pg_major: 18,
        };
        let rewrite = Rewrite::new(&job, Some(&job.source.join("data")));
        let s = |p: &str| dir.join(p).to_string_lossy().into_owned();
        assert_eq!(
            rewrite.apply(&s("app.lifer.desktop/app-data/thumb/1.webp")),
            s("app.lifer.beaver/app-data/thumb/1.webp")
        );
        for kept in [
            "app.lifer.desktop/data/Birds/heron.jpg",
            "app.lifer.desktopx/app-data/thumb/1.webp",
            "app.lifer.beaver/app-data/thumb/1.webp",
        ] {
            assert_eq!(rewrite.apply(&s(kept)), s(kept));
        }
        // A library elsewhere keeps nothing back.
        assert_eq!(
            Rewrite::new(&job, Some(Path::new("/Volumes/Archive A"))).keep,
            ""
        );
        assert_eq!(literal("it's"), "'it''s'");
    }

    // ---- A real cluster: run with LIFER_BRING_OVER_PG set to a PostgreSQL install (bin/) whose
    // major is any; the job's major check uses the fixture's own.
    //   LIFER_BRING_OVER_PG=~/.theseus/postgresql/19.0.0 cargo test --lib bring_over -- --ignored

    fn psql_url(job: &Job, url: &str, sql: &str) -> String {
        let out = pg_upgrade::command(&job.install.as_ref().unwrap().join("bin").join(exe("psql")))
            .arg(url)
            .args(["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", sql])
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{sql}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    // Starts the cluster under `root` on a spare port, runs `sql`, and stops it unless `keep`.
    fn query_keep(job: &Job, root: &Path, sql: &str, keep: bool) -> String {
        let bin = job.install.as_ref().unwrap().join("bin");
        let data = root.join("app-data/postgres-data");
        let work = job.target.parent().unwrap().join("query-logs");
        std::fs::create_dir_all(&work).unwrap();
        let servers = Servers {
            old_bin: bin.clone(),
            new_bin: bin.clone(),
            socket_dir: None,
            old_port: 0,
            new_port: pg_upgrade::free_port().unwrap(),
            work,
            password: std::fs::read_to_string(root.join("app-data/postgres-password"))
                .unwrap()
                .trim()
                .into(),
        };
        servers
            .start(&bin, &data, servers.new_port, "q.log")
            .unwrap();
        let out = servers.psql(servers.new_port, DB_NAME, sql);
        if !keep {
            pg_upgrade::stop_server(&bin, &data);
        }
        out.unwrap()
    }

    fn query(job: &Job, root: &Path, sql: &str) -> String {
        query_keep(job, root, sql, false)
    }

    // A Lifer app data folder with a small library database, made the way the app makes one.
    fn lifer_fixture(job: &Job) {
        let resources = job.target.parent().unwrap().join("resources");
        std::fs::create_dir_all(&resources).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(job.install.as_ref().unwrap(), resources.join("postgres"))
            .unwrap();
        let root = job.source.clone();
        let app_data = prefix(&root.join("app-data"));
        let library = prefix(&root.join("data"));
        // `_` swapped for `X`: what `LIKE` would also have matched.
        let lookalike = app_data.replace("lifer_bring", "liferXbring");
        let sql = format!(
            "CREATE TABLE users (id uuid PRIMARY KEY);
             CREATE TABLE captures_all (id uuid PRIMARY KEY, user_id uuid REFERENCES users, domain text);
             CREATE VIEW captures AS SELECT * FROM captures_all WHERE domain = 'wildlife';
             CREATE TABLE photos (id uuid PRIMARY KEY, capture_id uuid REFERENCES captures_all, display_path text, thumb_path text, preview_path varchar);
             CREATE TABLE originals (id int PRIMARY KEY, capture_id uuid REFERENCES captures_all, ref text, volume_id uuid, volume_relative_path text, upper_ref text GENERATED ALWAYS AS (upper(ref)) STORED);
             CREATE TABLE install_settings (key text PRIMARY KEY, value jsonb);
             CREATE TABLE schema_migrations (name text PRIMARY KEY);
             CREATE TABLE import_jobs (id uuid PRIMARY KEY, state text);
             CREATE TABLE import_job_files (job_id uuid REFERENCES import_jobs, path text);
             CREATE TABLE species (id int PRIMARY KEY, reference_thumb_path text);
             INSERT INTO users VALUES ('00000000-0000-0000-0000-000000000001');
             INSERT INTO captures_all SELECT ('00000000-0000-0000-0000-00000000000' || g)::uuid, '00000000-0000-0000-0000-000000000001', CASE WHEN g = 3 THEN 'general' ELSE 'wildlife' END FROM generate_series(1, 3) g;
             INSERT INTO photos SELECT id, id, {d} || 'display/' || id || '.webp', {d} || 'thumb/' || id || '.webp', NULL FROM captures_all;
             UPDATE photos SET preview_path = {look} || 'thumb/x.webp' WHERE id = '00000000-0000-0000-0000-000000000003';
             INSERT INTO originals VALUES
               (1, '00000000-0000-0000-0000-000000000001', {d} || 'library-incoming/2026/bird.jpg', NULL, NULL),
               (2, '00000000-0000-0000-0000-000000000002', {lib} || 'Birds/heron.jpg', NULL, 'Birds/heron.jpg'),
               (3, '00000000-0000-0000-0000-000000000003', {look} || 'thumb/x.webp', NULL, NULL);
             INSERT INTO install_settings VALUES ('instance_id', '\"b3c1\"');
             INSERT INTO schema_migrations VALUES ('248_user_modes_stamp.sql');
             INSERT INTO import_jobs VALUES ('00000000-0000-0000-0000-0000000000aa', 'done');
             INSERT INTO import_job_files VALUES ('00000000-0000-0000-0000-0000000000aa', {d} || 'app-imports/batch/a.jpg');
             INSERT INTO species VALUES (1, {d} || 'reference-thumb/1.webp');",
            d = literal(&app_data),
            lib = literal(&library),
            look = literal(&lookalike),
        );
        tauri::async_runtime::block_on(async {
            let (pg, url) = crate::embedded_db::start_embedded_postgres(&root, &resources)
                .await
                .expect("the fixture cluster starts");
            psql_url(job, &url, &sql);
            pg.stop().await.unwrap();
        });
        for id in 1..=3 {
            for kind in ["thumb", "display"] {
                touch(&root.join(format!(
                    "app-data/{kind}/00000000-0000-0000-0000-00000000000{id}.webp"
                )));
            }
        }
        for rel in [
            "app-data/secrets",
            "app-data/library-incoming/2026/bird.jpg",
            "app-data/database-backups/before.dump",
            "data/Birds/heron.jpg",
            "companion-cert.pem",
            "api.pid",
        ] {
            touch(&root.join(rel));
        }
        std::fs::write(root.join("desktop-config.json"), r#"{"mode":"local"}"#).unwrap();
        touch(
            &job.source_cache
                .as_ref()
                .unwrap()
                .join("models/bioclip.onnx"),
        );
    }

    fn snapshot(root: &Path) -> BTreeMap<PathBuf, String> {
        fn walk(dir: &Path, root: &Path, out: &mut BTreeMap<PathBuf, String>) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(&p, root, out);
                } else {
                    out.insert(
                        p.strip_prefix(root).unwrap().into(),
                        crate::embedded_db::sha256_file(&p).unwrap(),
                    );
                }
            }
        }
        let mut out = BTreeMap::new();
        walk(root, root, &mut out);
        out
    }

    #[test]
    #[ignore = "set LIFER_BRING_OVER_PG to a PostgreSQL install folder"]
    fn a_lifer_library_is_copied_rewritten_migrated_and_checked() {
        let dir = scratch("run");
        let mut job = job_in(&dir, 0);
        lifer_fixture(&job);
        job.pg_major = pg_upgrade::data_major(&job.source_data()).unwrap();
        let source_before = snapshot(&job.source);
        let no_migrations = |_: &str| Ok(());

        // A Postgres a crash left running on the source is stopped first.
        query_keep(&job, &job.source.clone(), "SELECT 1", true);
        assert!(job.source_data().join("postmaster.pid").exists());
        run(&job, &no_migrations).expect("the first run");
        assert!(!job.source_data().join("postmaster.pid").exists());
        let state = job.read_state().unwrap();
        assert_eq!(state.phase, Phase::Ready);
        assert_eq!(status(&job).phase, "ready");

        // The copy: what is carried, what isn't, and the library never.
        let stage = job.stage();
        assert!(stage.join("app-data/secrets").exists());
        assert!(stage.join("companion-cert.pem").exists());
        assert!(stage
            .join("app-data/library-incoming/2026/bird.jpg")
            .exists());
        assert!(!stage.join("api.pid").exists());
        assert!(!stage.join("app-data/database-backups").exists());
        assert!(!stage.join("data").exists());
        assert!(job.work().join("stage-cache/models/bioclip.onnx").exists());

        // Paths moved to this app's folder, the library's and a lookalike's kept.
        let old = prefix(&job.source);
        let new = prefix(&job.target);
        let rows = query(
            &job,
            &stage,
            "SELECT string_agg(v, '|' ORDER BY v) FROM (SELECT thumb_path v FROM photos UNION ALL SELECT display_path FROM photos \
             UNION ALL SELECT preview_path FROM photos WHERE preview_path IS NOT NULL UNION ALL SELECT ref FROM originals \
             UNION ALL SELECT path FROM import_job_files UNION ALL SELECT reference_thumb_path FROM species) s",
        );
        let rows: Vec<&str> = rows.split('|').collect();
        assert_eq!(rows.len(), 12);
        let library = prefix(&job.source.join("data"));
        for row in &rows {
            let kept = row.starts_with(&library) || row.contains("liferXbring");
            assert!(kept || row.starts_with(&new), "{row}");
            assert!(!row.starts_with(&old) || row.starts_with(&library), "{row}");
        }
        assert_eq!(rows.iter().filter(|r| r.contains("liferXbring")).count(), 2);
        assert_eq!(
            query(&job, &stage, "SELECT upper_ref FROM originals WHERE id = 1"),
            format!("{new}app-data/library-incoming/2026/bird.jpg").to_uppercase()
        );

        // The other app's folder is exactly as it was (its Postgres was stopped, so pg_control
        // aside), and the rerun after Ready does nothing.
        let mut after = snapshot(&job.source);
        let mut before = source_before.clone();
        for snap in [&mut after, &mut before] {
            snap.retain(|p, _| !p.starts_with("app-data/postgres-data"));
        }
        assert_eq!(after, before);
        run(&job, &no_migrations).unwrap();

        // A quit mid-check resumes on the same stage, without a second copy.
        let sentinel = stage.join("sentinel");
        touch(&sentinel);
        for phase in [Phase::Copying, Phase::Verifying, Phase::Failed] {
            let mut state = job.read_state().unwrap();
            state.phase = phase;
            job.write_state(&state).unwrap();
            assert_eq!(
                status(&job).phase,
                if phase == Phase::Failed {
                    "failed"
                } else {
                    "idle"
                }
            );
            run(&job, &no_migrations).unwrap();
            assert_eq!(job.read_state().unwrap().phase, Phase::Ready);
            assert!(sentinel.exists(), "{phase:?} resumed without copying again");
        }

        // Pending migrations: only the core tables must keep their counts.
        let mut state = job.read_state().unwrap();
        state.phase = Phase::Verifying;
        job.write_state(&state).unwrap();
        let migrate = |url: &str| {
            psql_url(&job, url, "CREATE TABLE IF NOT EXISTS added_later (user_id uuid); INSERT INTO schema_migrations VALUES ('249_x.sql') ON CONFLICT DO NOTHING");
            Ok(())
        };
        run(&job, &migrate).unwrap();

        // A newer library fails in plain words and keeps the stage.
        state.phase = Phase::Verifying;
        job.write_state(&state).unwrap();
        let newer = |_: &str| Err(crate::api::NEWER_LIBRARY.to_string());
        let err = run(&job, &newer).unwrap_err();
        assert!(err.contains("is newer than"), "{err}");
        assert_eq!(job.read_state().unwrap().phase, Phase::Failed);
        assert!(sentinel.exists());

        // The source opened since the copy: its pg_control changed, so the copy starts over.
        query(&job, &job.source, "SELECT 1");
        run(&job, &no_migrations).unwrap();
        assert!(!sentinel.exists(), "copied again");
        assert_eq!(job.read_state().unwrap().phase, Phase::Ready);

        // An import still running in the source refuses.
        query(
            &job,
            &job.source,
            "UPDATE import_jobs SET state = 'running'",
        );
        let err = run(&job, &no_migrations).unwrap_err();
        assert!(err.contains("was importing photos"), "{err}");

        // Cancel removes the copy and the record, and nothing of the source.
        CANCEL.store(true, Ordering::SeqCst);
        assert_eq!(run(&job, &no_migrations).unwrap_err(), "cancelled");
        CANCEL.store(false, Ordering::SeqCst);
        assert!(!job.work().exists() && !job.state_path().exists());
        assert!(job.source.join("data/Birds/heron.jpg").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
