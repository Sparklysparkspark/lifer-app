// Bring a library over from the other app of the family (MOD-4): copy its app data folder into
// a stage, then rewrite, migrate and check the staged database on a spare port. The other app's
// folders are only read; the library itself is never touched. The switch (MOD4-06) moves the
// stage into place. Every phase is recorded in bring-over.json, so a quit or crash resumes.
// When this app had photos of its own, its set-aside database is then merged into the library
// (MOD4-13): opened read-only on a spare port while the API's merge job runs, again at each start
// until it finishes.
use crate::fsutil::{self, clone_tree, clone_tree_fits};
use crate::pg_upgrade::{self, Servers};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf, MAIN_SEPARATOR};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_autostart::ManagerExt as _;

const STATE_FILE: &str = "bring-over.json";
const WORK_DIR: &str = "bring-over";
const STAGE: &str = "stage";
const STAGE_CACHE: &str = "stage-cache";
const DB_NAME: &str = "lifer";
const MB: u64 = 1024 * 1024;
const LAST_STEP: u8 = 7;
// Open decision 1: an empty library takes the brought-over one at once.
const SWITCH_WHEN_EMPTY: bool = true;
// The source opened since the copy: copy again before switching.
const STALE: &str = "stale";
const LIFER_ID: &str = "app.lifer.desktop";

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
    // Where older installs kept the library: originals are never copied.
    "data",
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

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
enum Phase {
    // Filling the stage. A rerun starts the copy again unless the stage is complete.
    Copying,
    // Rewriting, migrating and checking the staged database.
    Verifying,
    // The stage is whole and checked: the switch can take it.
    Ready,
    // Taking the stage into use, `step` by step. From step 1 on it only ever goes forward.
    Switching,
    // This app holds the library; the source keeps its old copy as a backup.
    Done,
    #[default]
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

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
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
    // The switch: its next step, where this app's own items are set aside, when it started, and
    // whether the source app started at login.
    #[serde(default)]
    step: u8,
    #[serde(default)]
    backup: Option<PathBuf>,
    #[serde(default)]
    at: u64,
    #[serde(default)]
    autostart: bool,
    // The source app's program, for Move back from this app; the library's owner file named it.
    #[serde(default)]
    source_exe: Option<PathBuf>,
    // Left for the next start: the owner file (library drive unplugged), the Lightroom plugin.
    #[serde(default)]
    owner_pending: bool,
    #[serde(default)]
    plugin: bool,
    // This app's own photos, set aside at the switch, still to merge into the library.
    #[serde(default)]
    merging: bool,
    // The merge's summary once it finished: { added, alreadyThere, keptBoth, reconnect, ... }.
    #[serde(default)]
    merge_summary: Option<serde_json::Value>,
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
    // A switch of its own the source hasn't finished counts as an update it must open to finish.
    let switching = std::fs::read_to_string(job.source.join("app-data").join(STATE_FILE))
        .ok()
        .and_then(|t| serde_json::from_str::<State>(&t).ok())
        .is_some_and(|s| s.phase == Phase::Switching);
    let blocked = if job.source.join("app-data/postgres-upgrade.json").exists() || switching {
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
        let label = match phase {
            "copying" => format!("Copying your {OTHER_NAME} library…"),
            "switching" => "Opening your library…".to_string(),
            "merging" => "Merging your libraries…".to_string(),
            _ => "Checking the copy…".to_string(),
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
        // Started but nothing reported yet: never the last run's state (a stale Failed).
        return crate::api::lock(&LIVE).clone().unwrap_or(Status {
            phase: "checking",
            ..Default::default()
        });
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
        Some(State {
            phase: Phase::Switching,
            step,
            error,
            ..
        }) => Status {
            phase: "switching",
            fraction: f64::from(step.saturating_sub(1)) / f64::from(LAST_STEP),
            error,
            ..Default::default()
        },
        Some(State {
            phase: Phase::Done,
            merging: true,
            error,
            ..
        }) => Status {
            phase: "merging",
            error,
            ..Default::default()
        },
        Some(State {
            phase: Phase::Done,
            at,
            merge_summary,
            ..
        }) => {
            let mut summary = merge_summary
                .filter(serde_json::Value::is_object)
                .unwrap_or_else(|| serde_json::json!({}));
            summary["broughtOverAt"] = at.into();
            summary["libraryInOtherAppData"] = library_in_source(job).into();
            Status {
                phase: "done",
                fraction: 1.0,
                summary: Some(summary),
                ..Default::default()
            }
        }
        // Nothing, or a run a quit interrupted: Start resumes it.
        _ => Status {
            phase: "idle",
            ..Default::default()
        },
    }
}

// This app's library still sits inside the other app's data folder (older installs). Path's
// starts_with compares whole components, so a folder that only shares a name doesn't count.
fn library_in_source(job: &Job) -> bool {
    crate::store::read_config(&job.target)
        .and_then(|c| c.data_dir)
        .is_some_and(|d| Path::new(&d).starts_with(&job.source))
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
    match job.read_state() {
        // Never written over: the switch finishes at the next start.
        Some(s) if s.phase == Phase::Switching => return Err(finishing()),
        // Already here (the source handed it over): nothing to bring.
        Some(s) if s.phase == Phase::Done && crate::handover::read(&job.source).is_some() => {
            return Ok(())
        }
        _ => {}
    }
    let result = run_steps(job, migrate);
    if result.is_err() && CANCEL.load(Ordering::SeqCst) {
        // Only this job's own folder and record; never the source.
        let _ = fsutil::remove_tree(&job.work());
        let _ = std::fs::remove_file(job.state_path());
        return Err("cancelled".into());
    }
    if let Err(error) = &result {
        let mut state = job.read_state().unwrap_or(State {
            source: job.source.clone(),
            ..Default::default()
        });
        state.phase = Phase::Failed;
        state.error = Some(error.clone());
        let _ = job.write_state(&state);
    }
    result
}

fn run_steps(job: &Job, migrate: Migrate) -> Result<(), String> {
    // A finished earlier bring-over (the library went back since) starts afresh.
    let previous = job.read_state().filter(|s| s.phase != Phase::Done);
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
                ..Default::default()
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

// Row counts of every table with a user_id or a foreign key to captures_all. A session-only
// function, as the bundled macOS server has no XML support for query_to_xml.
const COUNTS: &str = "CREATE FUNCTION pg_temp.bo_count(t text) RETURNS bigint LANGUAGE plpgsql AS $f$ \
    DECLARE n bigint; BEGIN EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n; RETURN n; END $f$; \
    SELECT coalesce(json_object_agg(t, pg_temp.bo_count(t)), '{}') FROM ( \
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
    with_stage(job, |servers| verify(job, state, servers, migrate))
}

/// Runs `f` with the staged database open on a spare port, and stops it after.
fn with_stage<T>(job: &Job, f: impl FnOnce(&Servers) -> Result<T, String>) -> Result<T, String> {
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
    // A quit or crash mid-check can leave it running from the last run.
    crate::embedded_db::clear_stale_lock_if_dead(&data);
    if data.join("postmaster.pid").exists() {
        pg_upgrade::stop_server(&bin, &data);
    }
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
        f(&servers)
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

// ---- The switch ------------------------------------------------------------------------------

// This app's own items that go with its database, set aside even when the stage has none, so a
// server link or phone certificate never stays beside a library it doesn't belong to.
const SET_ASIDE: &[&str] = &[
    "desktop-config.json",
    "companion.json",
    "companion-cert.pem",
    "companion-key.pem",
    "app-data/postgres-data",
    "app-data/postgres-password",
    "app-data/postgres-password.pending",
    "app-data/secrets",
    "app-data/server-link.json",
    "app-data/server-link-revokes.json",
];
// Derived images, named by photo or species id: the stage's join this app's beside them.
const MERGED: &[&str] = &[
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
];

fn finishing() -> String {
    format!(
        "Your library is still being opened. Quit {} and open it again to finish.",
        crate::APP_NAME
    )
}

/// What the switch needs from the running app, so tests can run it on temp folders.
struct Switch<'a> {
    /// This app, as the library's owner and the source's marker name it.
    me: crate::family::FamilyApp,
    /// This app's API settings.json (`~/.beaver/settings.json`).
    settings: Option<PathBuf>,
    /// This app's models cache.
    cache: Option<PathBuf>,
    /// This app's own modes and mode filing rules (`{ modes, rules }`), carried into the stage.
    own: Option<serde_json::Value>,
    source_autostart: bool,
    /// This app has photos of its own: merge them in after the switch.
    merge: bool,
    stop: &'a dyn Fn(),
    autostart: &'a dyn Fn(),
    // Called before each step; tests return an error to stop there, as a crash would.
    before: &'a dyn Fn(u8) -> Result<(), String>,
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

// YYYY-MM-DD (UTC) from seconds since 1970, for the backup folder's name.
fn date(secs: u64) -> String {
    let days = (secs / 86_400) as i64 + 719_468;
    let era = days.div_euclid(146_097);
    let doe = days - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

fn exists(path: &Path) -> bool {
    path.symlink_metadata().is_ok()
}

fn rename(from: &Path, to: &Path) -> Result<(), String> {
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::rename(from, to).map_err(|e| format!("{}: {e}", from.display()))
}

// Moves every file of `from` into `to`, folder by folder, then removes the emptied `from`.
fn merge_tree(from: &Path, to: &Path) -> Result<(), String> {
    std::fs::create_dir_all(to).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(from)
        .map_err(|e| e.to_string())?
        .flatten()
    {
        let (src, dst) = (entry.path(), to.join(entry.file_name()));
        if entry.file_type().is_ok_and(|t| t.is_dir()) && dst.is_dir() {
            merge_tree(&src, &dst)?;
        } else {
            rename(&src, &dst)?;
        }
    }
    std::fs::remove_dir(from).map_err(|e| e.to_string())
}

/// Takes the Ready stage into use. Each step is recorded before it runs and can run twice, so
/// a crash or quit finishes forward at the next start (`recover`). Before step 1 nothing has
/// changed; step 1 locks the source app out, so from there the switch only goes forward.
fn switch(job: &Job, sw: &Switch) -> Result<(), String> {
    let mut state = job
        .read_state()
        .ok_or_else(|| format!("Bring your {OTHER_NAME} library over again."))?;
    if state.phase == Phase::Ready {
        if job.source_pg_control() != state.pg_control {
            return Err(STALE.into());
        }
        if state.library_folder.as_ref().is_some_and(|l| !l.is_dir()) {
            return Err("Connect the drive that holds your library, then try again.".into());
        }
        if CANCEL.load(Ordering::SeqCst) {
            let _ = fsutil::remove_tree(&job.work());
            let _ = std::fs::remove_file(job.state_path());
            return Err("cancelled".into());
        }
        (sw.before)(0)?;
        if let Some(own) = &sw.own {
            carry_choices(job, own)?;
        }
        if sw.me.identifier == LIFER_ID {
            wildlife_only(job)?;
        }
        let at = now();
        let backups = crate::handover::backups_dir(&job.target);
        // Lifer taking its library back is a Move back; any other switch is a bring-over.
        let what = if sw.me.identifier == LIFER_ID {
            "move back"
        } else {
            "bring-over"
        };
        let base = format!("{} {} before {what}", date(at), crate::APP_NAME);
        let backup = (1..)
            .map(|n| match n {
                1 => backups.join(&base),
                n => backups.join(format!("{base} ({n})")),
            })
            .find(|p| !exists(p))
            .unwrap_or_default();
        state.source_exe = state
            .library_folder
            .as_deref()
            .and_then(crate::family::library_owner_app)
            .filter(|o| o.identifier == OTHER_ID)
            .map(|o| o.exe);
        state.phase = Phase::Switching;
        state.step = 1;
        state.at = at;
        state.backup = Some(backup);
        state.autostart = sw.source_autostart;
        state.merging = sw.merge;
        state.merge_summary = None;
        state.error = None;
        job.write_state(&state)?;
    }
    if state.phase != Phase::Switching {
        return Ok(());
    }
    let result = finish(job, &mut state, sw);
    if let Err(e) = &result {
        eprintln!("[bring_over] switch step {}: {e}", state.step);
        state.error = Some(finishing());
        let _ = job.write_state(&state);
    }
    result.map_err(|_| finishing())
}

fn finish(job: &Job, state: &mut State, sw: &Switch) -> Result<(), String> {
    let backup = state.backup.clone().ok_or("no backup folder")?;
    while state.step <= LAST_STEP {
        (sw.before)(state.step)?;
        set_live("switching", u64::from(state.step), u64::from(LAST_STEP));
        match state.step {
            // The source's marker first: from here it never opens its old copy, drive or not.
            1 => crate::handover::write(
                &job.source,
                &crate::handover::Marker {
                    to: sw.me.identifier.clone(),
                    name: sw.me.name.clone(),
                    exe: sw.me.exe.clone(),
                    at: state.at,
                    library_folder: state.library_folder.clone().unwrap_or_default(),
                },
            )
            .map_err(|e| e.to_string())?,
            // An unplugged drive can't take the owner file: retried at every start.
            2 => {
                state.owner_pending = state
                    .library_folder
                    .as_ref()
                    .is_some_and(|lib| crate::family::hand_library_to(lib, &sw.me).is_err());
            }
            3 => {
                (sw.stop)();
                // A crash can leave this app's own server running with nothing tracking it: it
                // must stop before its folder is set aside.
                if let Some(install) = &job.install {
                    let data = job.target.join("app-data").join("postgres-data");
                    pg_upgrade::stop_server(&install.join("bin"), &data);
                }
            }
            4 => set_aside(job, &backup)?,
            5 => move_in(job, sw.cache.as_deref())?,
            6 => write_settings(job, state, sw)?,
            // Move back: this app's own marker goes last, once it holds the whole library.
            _ => crate::handover::clear(&job.target).map_err(|e| e.to_string())?,
        }
        state.step += 1;
        if state.step > LAST_STEP {
            state.phase = Phase::Done;
            state.plugin = true;
        }
        job.write_state(state)?;
    }
    Ok(())
}

// Every item the stage replaces, and this app's own database items, into the backup folder.
fn set_aside(job: &Job, backup: &Path) -> Result<(), String> {
    let staged = items(&job.stage());
    let rels = SET_ASIDE
        .iter()
        .map(|r| r.to_string())
        .chain(staged)
        .filter(|r| r != "app-data" && !MERGED.contains(&r.as_str()));
    for rel in rels {
        let (from, to) = (job.target.join(&rel), backup.join(&rel));
        if exists(&from) && !exists(&to) {
            rename(&from, &to)?;
        }
    }
    Ok(())
}

fn move_in(job: &Job, cache: Option<&Path>) -> Result<(), String> {
    let stage = job.stage();
    for rel in items(&stage).into_iter().filter(|r| r != "app-data") {
        let (from, to) = (stage.join(&rel), job.target.join(&rel));
        if MERGED.contains(&rel.as_str()) {
            merge_tree(&from, &to)?;
        } else if exists(&to) {
            return Err(format!("{} is in the way", to.display()));
        } else {
            rename(&from, &to)?;
        }
    }
    if let Some(cache) = cache {
        crate::model_cache::move_from_app_data(&job.work().join(STAGE_CACHE), cache);
    }
    // Only what is left of this job's own copy.
    fsutil::remove_tree(&job.work()).map_err(|e| e.to_string())
}

// This app opens the library where the source did, in the same mode.
fn write_settings(job: &Job, state: &State, sw: &Switch) -> Result<(), String> {
    if let (Some(path), Some(lib)) = (&sw.settings, &state.library_folder) {
        let mut settings = std::fs::read_to_string(path)
            .ok()
            .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
            .filter(serde_json::Value::is_object)
            .unwrap_or_else(|| serde_json::json!({}));
        let lib = lib.to_string_lossy();
        settings["dataDir"] = lib.as_ref().into();
        settings["librarySeen"] = lib.as_ref().into();
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let json = serde_json::to_vec_pretty(&settings).map_err(|e| e.to_string())?;
        fsutil::write_atomic(path, &json, None).map_err(|e| e.to_string())?;
    }
    // A library in the source's app data folder was its default; here it has to be named.
    if let Some(mut config) = crate::store::read_config(&job.target) {
        if config.mode.as_deref() == Some("local") && config.data_dir.is_none() {
            config.data_dir = state
                .library_folder
                .as_ref()
                .map(|l| l.to_string_lossy().into_owned());
            let json = serde_json::to_vec_pretty(&config).map_err(|e| e.to_string())?;
            fsutil::write_atomic(&job.target.join("desktop-config.json"), &json, None)
                .map_err(|e| e.to_string())?;
        }
    }
    if state.autostart {
        (sw.autostart)();
    }
    Ok(())
}

// Lifer is Wildlife only: photos in other modes come back with the library, unseen (Settings >
// Library counts them), until Beaver opens it again and adds its own modes back. Stamped like any
// modes change, so a linked server's older choice can't sync the other modes back in.
fn wildlife_only(job: &Job) -> Result<(), String> {
    // No server to open it with (a build that can't check a copy either): nothing to change.
    if job.install.is_none()
        || !job
            .stage()
            .join("app-data/postgres-data/PG_VERSION")
            .exists()
    {
        return Ok(());
    }
    with_stage(job, |servers| {
        let sql = "UPDATE users SET modes = '{wildlife}', modes_changed_at = now() \
                   WHERE modes <> '{wildlife}'";
        servers
            .psql(servers.new_port, DB_NAME, sql)
            .map(|_| ())
            .map_err(|e| {
                eprintln!("[bring_over] modes: {e}");
                "Couldn't open the copy of your library's database. Try again.".to_string()
            })
    })
}

// Users' modes become the stage's plus this app's (stamped when that adds one), and each mode
// filing rule only this app has is added.
fn carry_choices(job: &Job, own: &serde_json::Value) -> Result<(), String> {
    let modes: Vec<String> = own["modes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| m.as_str().map(literal))
        .collect();
    if modes.is_empty()
        || !job
            .stage()
            .join("app-data/postgres-data/PG_VERSION")
            .exists()
    {
        return Ok(());
    }
    let rules = literal(&if own["rules"].is_object() {
        own["rules"].to_string()
    } else {
        "{}".into()
    });
    let sql = format!(
        "UPDATE users u SET modes = u.modes || n.added, \
         modes_changed_at = CASE WHEN cardinality(n.added) > 0 THEN now() ELSE u.modes_changed_at END, \
         mode_filing_rules = {rules}::jsonb || u.mode_filing_rules \
         FROM (SELECT id, ARRAY(SELECT m FROM unnest(ARRAY[{}]::text[]) m WHERE m <> ALL(modes)) AS added FROM users) n \
         WHERE u.id = n.id",
        modes.join(",")
    );
    with_stage(job, |servers| {
        servers
            .psql(servers.new_port, DB_NAME, &sql)
            .map(|_| ())
            .map_err(|e| {
                eprintln!("[bring_over] modes: {e}");
                "Couldn't open the copy of your library's database. Try again.".to_string()
            })
    })
}

/// At startup, before the family check reads any marker: a switch a quit or crash stopped
/// finishes forward. Before step 1 the stage just waits for a retry.
fn recover_with(job: &Job, sw: &Switch) -> Result<(), String> {
    let Some(mut state) = job.read_state() else {
        return Ok(());
    };
    match state.phase {
        // Step 1 never ran and the source opened since: its edits aren't in the stage.
        Phase::Switching
            if state.step == 1
                && crate::handover::read(&job.source).is_none()
                && job.source_pg_control() != state.pg_control =>
        {
            state.phase = Phase::Ready;
            job.write_state(&state)
        }
        Phase::Switching => {
            let result = finish(job, &mut state, sw);
            if result.is_err() {
                state.error = Some(finishing());
                let _ = job.write_state(&state);
            }
            result
        }
        Phase::Done if state.owner_pending => {
            let lib = state.library_folder.clone().unwrap_or_default();
            if crate::family::hand_library_to(&lib, &sw.me).is_ok() {
                state.owner_pending = false;
                job.write_state(&state)?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

// ---- The merge -------------------------------------------------------------------------------

const MERGE_PATH: &str = "/library/merge";
const MERGE_POLL: std::time::Duration = std::time::Duration::from_secs(2);

/// What the merge needs from the running app, so tests can fake the API and the spare server.
struct Merge<'a> {
    /// Starts the set-aside database (the backup folder) on a spare port: its URL.
    start: &'a dyn Fn(&Path) -> Result<String, String>,
    stop: &'a dyn Fn(&Path),
    /// POST /library/merge with this body.
    post: &'a dyn Fn(serde_json::Value) -> Result<(), String>,
    /// GET /library/merge.
    get: &'a dyn Fn() -> Result<serde_json::Value, String>,
    /// Between polls; an error stops here (a quit), to resume at the next start.
    wait: &'a dyn Fn() -> Result<(), String>,
}

/// Merges this app's set-aside photos into the library, resuming the API's job where it stopped.
/// The spare server runs only while this does; the merge is done once the job returns its summary.
fn merge(job: &Job, m: &Merge) -> Result<(), String> {
    let Some(mut state) = job
        .read_state()
        .filter(|s| s.phase == Phase::Done && s.merging)
    else {
        return Ok(());
    };
    let backup = state.backup.clone().unwrap_or_default();
    let result = if backup.join("app-data/postgres-data/PG_VERSION").exists() {
        (m.start)(&backup).and_then(|url| {
            let result = drive_merge(job, &backup, &url, m);
            (m.stop)(&backup);
            result
        })
    } else {
        Err("The photos set aside for the merge are missing.".into())
    };
    match result {
        Ok(summary) => {
            state.merging = false;
            state.merge_summary = Some(summary);
            state.error = None;
        }
        Err(e) => {
            eprintln!("[bring_over] merge: {e}");
            state.error = Some(e);
        }
    }
    job.write_state(&state)?;
    Ok(())
}

fn drive_merge(
    job: &Job,
    backup: &Path,
    url: &str,
    m: &Merge,
) -> Result<serde_json::Value, String> {
    let body = serde_json::json!({
        "sourceUrl": url,
        "sourceSecretsDir": backup.join("app-data").join("secrets"),
        // The set-aside rows point at derived images in this app's data folder, where they stayed.
        "sourceAppData": job.target.join("app-data"),
    });
    let start = || match (m.post)(body.clone()) {
        // Already running: this run carries on with it.
        Err(e) if e.contains("409") => Ok(()),
        other => other,
    };
    start()?;
    loop {
        (m.wait)()?;
        let s = (m.get)()?;
        let n = |k: &str| s[k].as_u64().unwrap_or(0);
        set_live("merging", n("processed"), n("total"));
        if s["running"] == true {
            continue;
        }
        if let Some(error) = s["error"].as_str() {
            return Err(error.to_string());
        }
        if s["result"].is_object() {
            return Ok(s["result"].clone());
        }
        // Nothing running and nothing finished: the API restarted. The job resumes from its record.
        start()?;
    }
}

// Read-only for every session, so the backup's data is never changed (the API opens it read-only too).
fn merge_server_options(port: u16) -> String {
    format!("-p {port} -c listen_addresses=127.0.0.1 -c default_transaction_read_only=on")
}

fn merge_url(password: &str, port: u16) -> String {
    let mut url =
        url::Url::parse(&format!("postgres://127.0.0.1:{port}/{DB_NAME}")).expect("a valid URL");
    let _ = url.set_username("postgres");
    let _ = url.set_password(Some(password));
    url.to_string()
}

// The spare server, so a quit stops it: (bin, data folder).
static MERGE_SERVER: Mutex<Option<(PathBuf, PathBuf)>> = Mutex::new(None);

fn start_merge_server(job: &Job, backup: &Path) -> Result<String, String> {
    let failed = |e: String| {
        eprintln!("[bring_over] merge server: {e}");
        "Couldn't open the photos set aside for the merge. Quit and open the app to try again."
            .to_string()
    };
    let bin = job
        .install
        .as_ref()
        .ok_or("This build of the app can't merge libraries.")?
        .join("bin");
    let data = backup.join("app-data").join("postgres-data");
    let logs = job.work().join("logs");
    std::fs::create_dir_all(&logs).map_err(|e| failed(e.to_string()))?;
    // A crash can leave it running from the last start.
    crate::embedded_db::clear_stale_lock_if_dead(&data);
    if data.join("postmaster.pid").exists() {
        pg_upgrade::stop_server(&bin, &data);
    }
    let port = pg_upgrade::free_port().map_err(failed)?;
    let out = pg_upgrade::command(&bin.join(exe("pg_ctl")))
        .arg("start")
        .arg("-w")
        .args(["-t", "300"])
        .arg("-D")
        .arg(&data)
        .arg("-l")
        .arg(logs.join("merge-server.log"))
        .arg("-o")
        .arg(merge_server_options(port))
        .output()
        .map_err(|e| failed(e.to_string()))?;
    if !out.status.success() {
        return Err(failed(String::from_utf8_lossy(&out.stderr).into_owned()));
    }
    *crate::api::lock(&MERGE_SERVER) = Some((bin.clone(), data));
    let mut servers = Servers {
        old_bin: bin.clone(),
        new_bin: bin,
        socket_dir: None,
        old_port: 0,
        new_port: port,
        work: logs,
        password: String::new(),
    };
    let mut password = None;
    for candidate in crate::embedded_db::password_candidates(backup) {
        servers.password = candidate;
        if servers.psql(port, DB_NAME, "SELECT 1").is_ok() {
            password = Some(servers.password);
            break;
        }
    }
    match password {
        Some(p) => Ok(merge_url(&p, port)),
        None => {
            stop_merge_server();
            Err(failed("no password opens it".into()))
        }
    }
}

/// Stops the merge's spare server, if one runs (after the merge, and when the app quits).
pub(crate) fn stop_merge_server() {
    if let Some((bin, data)) = crate::api::lock(&MERGE_SERVER).take() {
        pg_upgrade::stop_server(&bin, &data);
    }
}

fn spawn_merge(job: Job) {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    *crate::api::lock(&LIVE) = None;
    std::thread::spawn(move || {
        let m = Merge {
            start: &|backup| start_merge_server(&job, backup),
            stop: &|_| stop_merge_server(),
            post: &|body| {
                tauri::async_runtime::block_on(crate::api::shell_post(MERGE_PATH, body)).map(|_| ())
            },
            get: &|| tauri::async_runtime::block_on(crate::api::shell_call(false, MERGE_PATH)),
            wait: &|| {
                std::thread::sleep(MERGE_POLL);
                Ok(())
            },
        };
        if let Err(e) = merge(&job, &m) {
            eprintln!("[bring_over] merge: {e}");
        }
        RUNNING.store(false, Ordering::SeqCst);
    });
}

// ---- Backups ---------------------------------------------------------------------------------

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Backup {
    id: String,
    label: String,
    bytes: u64,
    created_at: u64,
}

const OLD_COPY: &str = "other";

// The source's old copy, once it handed its library to this app: what a bring-over copies,
// never its library folder (inside its app data on older installs) nor its marker.
fn old_copy(job: &Job, me: &str) -> Option<(crate::handover::Marker, Vec<PathBuf>)> {
    let marker = crate::handover::read(&job.source).filter(|m| m.to == me)?;
    let lib = &marker.library_folder;
    let paths: Vec<PathBuf> = items(&job.source)
        .into_iter()
        .filter(|rel| rel.starts_with("app-data/") && classify(rel) == Some(true))
        .map(|rel| job.source.join(rel))
        .filter(|p| lib.as_os_str().is_empty() || !(p.starts_with(lib) || lib.starts_with(p)))
        .collect();
    (!paths.is_empty()).then_some((marker, paths))
}

fn backups(job: &Job, me: &str) -> Vec<Backup> {
    let dir = crate::handover::backups_dir(&job.target);
    let mut out: Vec<Backup> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let created_at = e
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_secs());
            Backup {
                bytes: pg_upgrade::bytes_at(&e.path()),
                label: name.clone(),
                id: name,
                created_at,
            }
        })
        .collect();
    out.sort_by(|a, b| a.id.cmp(&b.id));
    if let Some((marker, paths)) = old_copy(job, me) {
        out.push(Backup {
            id: OLD_COPY.into(),
            label: format!("Your {OTHER_NAME} library before it came over"),
            bytes: paths.iter().map(|p| pg_upgrade::bytes_at(p)).sum(),
            created_at: marker.at,
        });
    }
    out
}

const WAIT_FOR_MERGE: &str = "Wait for the merge to finish.";

fn merging(job: &Job) -> bool {
    job.read_state()
        .is_some_and(|s| s.phase == Phase::Done && s.merging)
}

// Only an id `backups` lists; the library folder is never under either kind.
fn remove_backup(job: &Job, me: &str, id: &str) -> Result<(), String> {
    // The merge reads this app's own photos from their backup until it finishes.
    if merging(job)
        && job
            .read_state()
            .and_then(|s| s.backup)
            .is_some_and(|b| b.file_name() == Some(std::ffi::OsStr::new(id)))
    {
        return Err(WAIT_FOR_MERGE.into());
    }
    let failed = |e: std::io::Error| {
        eprintln!("[bring_over] remove backup: {e}");
        "Couldn't remove the backup. Try again.".to_string()
    };
    if id == OLD_COPY {
        let (_, paths) = old_copy(job, me).ok_or("That backup is already gone.")?;
        for path in paths {
            if path.is_dir() {
                fsutil::remove_tree(&path).map_err(failed)?;
            } else {
                std::fs::remove_file(&path).map_err(failed)?;
            }
        }
        return Ok(());
    }
    // One folder of the backups folder, by its plain name.
    let dir = crate::handover::backups_dir(&job.target).join(id);
    if Path::new(id).file_name() != Some(std::ffi::OsStr::new(id)) || !dir.is_dir() {
        return Err("That backup is already gone.".into());
    }
    fsutil::remove_tree(&dir).map_err(failed)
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

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    let home = app.path().home_dir().ok()?;
    Some(home.join(crate::SETTINGS_DIR).join("settings.json"))
}

// The source app starts at login: tauri-plugin-autostart names its entry after the app.
fn other_autostart(app: &AppHandle) -> bool {
    #[cfg(windows)]
    {
        let _ = app;
        pg_upgrade::command(Path::new("reg"))
            .args([
                "query",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                OTHER_NAME,
            ])
            .status()
            .is_ok_and(|s| s.success())
    }
    #[cfg(not(windows))]
    {
        let Ok(home) = app.path().home_dir() else {
            return false;
        };
        if cfg!(target_os = "macos") {
            home.join(format!("Library/LaunchAgents/{OTHER_NAME}.plist"))
                .exists()
        } else {
            home.join(format!(".config/autostart/{OTHER_NAME}.desktop"))
                .exists()
        }
    }
}

const OWN: &str = "SELECT json_build_object('photos', (SELECT count(*) FROM captures_all), \
    'importing', (SELECT count(*) FROM import_jobs WHERE state IN ('scanning', 'running', 'paused', 'offline')), \
    'modes', (SELECT modes FROM users LIMIT 1), 'rules', (SELECT mode_filing_rules FROM users LIMIT 1))";

// This app's own library while its database is open: { photos, importing, modes, rules }.
fn own_library(app: &AppHandle, job: &Job) -> Option<serde_json::Value> {
    let state = app.state::<crate::api::ApiState>();
    let url = crate::api::lock(&state.postgres)
        .as_ref()
        .map(crate::embedded_db::connection_url)?;
    let psql = job.install.as_ref()?.join("bin").join(exe("psql"));
    let out = pg_upgrade::command(&psql)
        .arg(&url)
        .args(["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", OWN])
        .output()
        .ok()?;
    if !out.status.success() {
        eprintln!(
            "[bring_over] own library: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        return None;
    }
    serde_json::from_slice(&out.stdout).ok()
}

fn live_switch<'a>(
    app: &AppHandle,
    own: Option<serde_json::Value>,
    merge: bool,
    stop: &'a dyn Fn(),
    autostart: &'a dyn Fn(),
) -> Switch<'a> {
    Switch {
        me: crate::family::this_app(app, None),
        settings: settings_path(app),
        cache: app.path().app_cache_dir().ok(),
        own,
        source_autostart: other_autostart(app),
        merge,
        stop,
        autostart,
        before: &|_| Ok(()),
    }
}

/// Copies and checks (or resumes), then switches; this app's own photos, if any, are merged in
/// once the library is open (MOD-4b). A Move back takes no merge (this app's copy is the stale
/// one). True once switched.
fn bring_and_switch(app: &AppHandle, job: &Job, auto: bool) -> Result<bool, String> {
    let resources = crate::api::resources_root(app);
    let migrate = |url: &str| {
        tauri::async_runtime::block_on(crate::api::run_migrations(app, &resources, url, None))
    };
    let moving_back = crate::handover::read(&job.target).is_some();
    let stop = || tauri::async_runtime::block_on(crate::api::stop_api_async(app));
    let autostart = || {
        let _ = app.autolaunch().enable();
    };
    for _ in 0..2 {
        run(job, &migrate)?;
        if job.read_state().is_none_or(|s| s.phase != Phase::Ready) {
            return Ok(false);
        }
        if auto && !SWITCH_WHEN_EMPTY && !moving_back {
            return Ok(false);
        }
        let own = if moving_back {
            None
        } else {
            own_library(app, job)
        };
        if own
            .as_ref()
            .is_some_and(|o| o["importing"].as_i64().unwrap_or(0) > 0)
        {
            return Err(format!(
                "{} is importing photos. Let the import finish, then try again.",
                crate::APP_NAME
            ));
        }
        // Unknown (its database didn't answer) counts as photos: they are merged, never left behind.
        let empty = match &own {
            Some(o) => o["photos"].as_i64() == Some(0),
            None => !job
                .target
                .join("app-data/postgres-data/PG_VERSION")
                .exists(),
        };
        let merge = !moving_back && !empty;
        match switch(job, &live_switch(app, own, merge, &stop, &autostart)) {
            Err(e) if e == STALE => continue,
            result => return result.map(|_| true),
        }
    }
    Err(format!(
        "{OTHER_NAME} was opened during the copy. Try again."
    ))
}

// After the switch: the window opens the library; a switch that stopped part way says so.
fn after_switch(app: &AppHandle, job: &Job, result: Result<bool, String>) {
    let Some(window) = app.get_webview_window(crate::WINDOW_LABEL) else {
        return;
    };
    match result {
        Ok(true) => {
            if let Err(e) = crate::family::start_after_page(app, &window) {
                crate::show_setup_error(app, &e);
            }
        }
        Err(e)
            if job
                .read_state()
                .is_some_and(|s| s.phase == Phase::Switching) =>
        {
            crate::show_setup_error(app, &e)
        }
        _ => {}
    }
}

fn spawn_job(app: AppHandle, job: Job, auto: bool) {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    CANCEL.store(false, Ordering::SeqCst);
    *crate::api::lock(&LIVE) = None;
    std::thread::spawn(move || {
        let result = bring_and_switch(&app, &job, auto);
        if let Err(e) = &result {
            eprintln!("[bring_over] stopped: {e}");
        }
        RUNNING.store(false, Ordering::SeqCst);
        after_switch(&app, &job, result);
    });
}

/// At startup, before the family check: finishes a switch a quit or crash stopped. An error
/// means this app must not open its library yet.
pub(crate) fn recover(app: &AppHandle) -> Result<(), String> {
    if !crate::app_data_dir(app)
        .join("app-data")
        .join(STATE_FILE)
        .exists()
    {
        return Ok(());
    }
    let Some(job) = job_for(app) else {
        return Ok(());
    };
    let autostart = || {
        let _ = app.autolaunch().enable();
    };
    recover_with(&job, &live_switch(app, None, false, &|| {}, &autostart)).map_err(|e| {
        eprintln!("[bring_over] recover: {e}");
        finishing()
    })
}

/// Once the API answers after a switch: a Lightroom plugin stamped for the source app shows
/// as older here, so it is installed again as this app (once, best effort), and a merge still
/// to do starts or resumes.
pub(crate) async fn after_start(app: &AppHandle) {
    if !crate::app_data_dir(app)
        .join("app-data")
        .join(STATE_FILE)
        .exists()
    {
        return;
    }
    let Some(job) = job_for(app) else {
        return;
    };
    if job
        .read_state()
        .is_some_and(|s| s.phase == Phase::Done && s.merging)
    {
        let Some(again) = job_for(app) else {
            return;
        };
        spawn_merge(again);
    }
    let Some(mut state) = job
        .read_state()
        .filter(|s| s.phase == Phase::Done && s.plugin)
    else {
        return;
    };
    state.plugin = false;
    if job.write_state(&state).is_err() {
        return;
    }
    let older = crate::api::shell_call(false, "/lightroom/plugin")
        .await
        .is_ok_and(|p| p["installed"] == "older");
    if older {
        if let Err(e) = crate::api::shell_call(true, "/lightroom/plugin").await {
            eprintln!("[bring_over] Lightroom plugin: {e}");
        }
    }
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

/// Blocked until the other app finishes its update or move: opens it, then this app quits, as
/// only one of the two runs at a time.
#[tauri::command]
pub(crate) fn bring_over_open_other(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    allowed(&window)?;
    let elsewhere = || format!("Open {OTHER_NAME} from your applications.");
    let exe = job_for(&app)
        .and_then(|job| {
            let config = crate::store::read_config(&job.source)?;
            library_folder(&job.source, &config)
        })
        .and_then(|folder| crate::family::library_owner_app(&folder))
        .filter(|o| o.identifier == OTHER_ID && o.exe.exists())
        .ok_or_else(elsewhere)?
        .exe;
    crate::family::release(&app);
    crate::family::launch(&exe, &[]).map_err(|_| elsewhere())?;
    app.exit(0);
    Ok(())
}

/// Starts the job, or resumes it from where it stopped; returns at once.
#[tauri::command]
pub(crate) fn bring_over_start(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    allowed(&window)?;
    if !cfg!(feature = "beaver") {
        return Err("Not available in this app.".into());
    }
    let job = job_for(&app).ok_or(format!("{OTHER_NAME}'s library isn't on this computer."))?;
    // A merge that stopped on an error tries again.
    if merging(&job) {
        spawn_merge(job);
    } else {
        spawn_job(app, job, true);
    }
    Ok(())
}

/// Ready: switch now (with SWITCH_WHEN_EMPTY off, the person's Open).
#[tauri::command]
pub(crate) fn bring_over_open(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    allowed(&window)?;
    if !cfg!(feature = "beaver") {
        return Err("Not available in this app.".into());
    }
    let job = job_for(&app).ok_or(format!("{OTHER_NAME}'s library isn't on this computer."))?;
    spawn_job(app, job, false);
    Ok(())
}

/// Move back, both builds. With this app's marker (the moved page): bring the library back from
/// the app it went to, the same job the other way. Without one (this app holds the library):
/// the other app does it, with its own migrations deciding whether it can open this library.
#[tauri::command]
pub(crate) async fn handover_move_back(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<(), String> {
    allowed(&window)?;
    let job = job_for(&app).ok_or(format!("{OTHER_NAME}'s library isn't on this computer."))?;
    if merging(&job) {
        return Err(WAIT_FOR_MERGE.into());
    }
    // The other app holds the library and hasn't finished merging into it.
    let theirs: Option<State> =
        std::fs::read_to_string(job.source.join("app-data").join(STATE_FILE))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok());
    if theirs.is_some_and(|s| s.phase == Phase::Done && s.merging) {
        return Err(format!("Open {OTHER_NAME} and let its merge finish first."));
    }
    if crate::handover::read(&job.target).is_none() {
        let elsewhere = || format!("Open {OTHER_NAME}, then choose Move back there.");
        let exe = job
            .read_state()
            .filter(|s| s.phase == Phase::Done)
            .and_then(|s| s.source_exe)
            .filter(|e| e.exists())
            .ok_or_else(elsewhere)?;
        crate::family::release(&app);
        crate::family::launch(&exe, &[crate::family::MOVE_BACK_ARG]).map_err(|_| elsewhere())?;
        app.exit(0);
        return Ok(());
    }
    crate::family::claim_waiting(&app).await?;
    if RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Your library is already moving.".into());
    }
    CANCEL.store(false, Ordering::SeqCst);
    *crate::api::lock(&LIVE) = None;
    let worker_app = app.clone();
    let worker = std::thread::spawn(move || bring_and_switch(&worker_app, &job, true));
    let result = tauri::async_runtime::spawn_blocking(move || worker.join())
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_else(|| Err("Couldn't move your library back. Try again.".into()));
    RUNNING.store(false, Ordering::SeqCst);
    match result {
        Ok(true) => crate::family::start_after_page(&app, &window),
        other => {
            // Nothing opened here: the other app may open again.
            crate::family::release(&app);
            Err(other.err().unwrap_or_else(|| {
                format!("{OTHER_NAME}'s library isn't ready to move back. Try again.")
            }))
        }
    }
}

/// Folders set aside by a bring-over or Move back, and the other app's old copy once it handed
/// its library here (both builds).
#[tauri::command]
pub(crate) async fn library_backups(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Vec<Backup>, String> {
    allowed(&window)?;
    let me = app.config().identifier.clone();
    let Some(job) = job_for(&app) else {
        return Ok(Vec::new());
    };
    tauri::async_runtime::spawn_blocking(move || backups(&job, &me))
        .await
        .map_err(|_| "Couldn't list the backups. Try again.".to_string())
}

/// Removes one backup after the page's confirm; it can't be undone. Never the library folder.
#[tauri::command]
pub(crate) async fn library_backup_remove(
    window: WebviewWindow,
    app: AppHandle,
    id: String,
) -> Result<(), String> {
    allowed(&window)?;
    let me = app.config().identifier.clone();
    let job = job_for(&app).ok_or("That backup is already gone.")?;
    tauri::async_runtime::spawn_blocking(move || remove_backup(&job, &me, &id))
        .await
        .map_err(|_| "Couldn't remove the backup. Try again.".to_string())?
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
        if job.read_state().is_some_and(|s| {
            matches!(
                s.phase,
                Phase::Copying | Phase::Verifying | Phase::Ready | Phase::Failed
            )
        }) {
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
    fn a_library_counts_as_inside_the_other_apps_data_only_by_whole_folders() {
        let dir = scratch("inside");
        let job = job_in(&dir, 18);
        let at = |lib: PathBuf| {
            let config = crate::store::DesktopConfig {
                mode: Some("local".into()),
                data_dir: Some(lib.to_string_lossy().into_owned()),
                ..Default::default()
            };
            crate::store::write_config(&job.target, &config).unwrap();
            library_in_source(&job)
        };
        assert!(at(job.source.join("data")));
        // Same name, another place; and a sibling that only starts with the same text.
        assert!(!at(dir.join("Archive/app.lifer.desktop/data")));
        assert!(!at(dir.join("app.lifer.desktop-old/data")));
        let _ = std::fs::remove_dir_all(&dir);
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
        // Its own switch (a Move back's source) not finished yet.
        let state = job.source.join("app-data").join(STATE_FILE);
        std::fs::write(&state, r#"{"phase":"switching","source":"/x","libraryFolder":null,"pgControl":null,"cloned":false,"bytesTotal":0,"baseline":null,"error":null,"step":4}"#).unwrap();
        assert_eq!(blocked(&job), Some("updating"));
        std::fs::remove_file(&state).unwrap();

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
        // Joined part by part so the values use this system's separator, as stored paths do.
        let s = |p: &str| {
            p.split('/')
                .fold(dir.to_path_buf(), |acc, part| acc.join(part))
                .to_string_lossy()
                .into_owned()
        };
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

    // ---- The switch, on folders only (no database) --------------------------------------------

    const LIFER: &str = "app.lifer.desktop";
    const BEAVER: &str = "app.lifer.beaver";

    fn family_app(id: &str) -> crate::family::FamilyApp {
        crate::family::FamilyApp {
            identifier: id.into(),
            name: id.into(),
            exe: PathBuf::from(format!("/Applications/{id}")),
            pid: None,
            program: None,
        }
    }

    fn put(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn text(path: &Path) -> String {
        std::fs::read_to_string(path).unwrap_or_default()
    }

    // A job from `from` into `to` (either way round), with its verified stage made by hand.
    fn staged(dir: &Path, from: &str, to: &str, lib: &Path, tag: &str) -> Job {
        let job = Job {
            source: dir.join(from),
            target: dir.join(to),
            source_settings: None,
            source_cache: None,
            install: None,
            pg_major: 18,
        };
        let stage = job.stage();
        put(&stage.join("desktop-config.json"), r#"{"mode":"local"}"#);
        put(&stage.join("app-data/postgres-data/PG_VERSION"), tag);
        put(&stage.join("app-data/secrets"), tag);
        put(&stage.join(format!("app-data/thumb/{tag}.webp")), tag);
        put(&stage.join("app-data/maps/world.pmtiles"), tag);
        put(&job.work().join("stage-cache/models/m.onnx"), tag);
        job.write_state(&State {
            phase: Phase::Ready,
            source: job.source.clone(),
            library_folder: Some(lib.to_path_buf()),
            ..Default::default()
        })
        .unwrap();
        job
    }

    fn switch_to<'a>(
        dir: &Path,
        me: &str,
        stop: &'a dyn Fn(),
        before: &'a dyn Fn(u8) -> Result<(), String>,
    ) -> Switch<'a> {
        Switch {
            me: family_app(me),
            settings: Some(dir.join(format!("home/{me}/settings.json"))),
            cache: Some(dir.join(format!("cache/{me}"))),
            own: None,
            source_autostart: false,
            merge: false,
            stop,
            autostart: &|| {},
            before,
        }
    }

    fn opens(app_data: &Path, lib: &Path, id: &str) -> bool {
        crate::family::check_owner_in(app_data, lib, &family_app(id)).is_ok()
    }

    // Lifer with a library its owner file names, and a Beaver that already has its own items.
    fn two_apps(name: &str) -> (PathBuf, PathBuf) {
        let dir = scratch(name);
        let lib = dir.join("Archive A/Family Trips");
        put(&lib.join("Birds/heron.jpg"), "original");
        crate::family::hand_library_to(&lib, &family_app(LIFER)).unwrap();
        let lifer = dir.join(LIFER);
        put(&lifer.join("desktop-config.json"), r#"{"mode":"local"}"#);
        put(&lifer.join("app-data/postgres-data/PG_VERSION"), "lifer");
        let beaver = dir.join(BEAVER);
        put(&beaver.join("app-data/postgres-data/PG_VERSION"), "beaver");
        put(&beaver.join("app-data/secrets"), "beaver");
        put(&beaver.join("app-data/server-link.json"), "beaver");
        put(&beaver.join("app-data/thumb/b.webp"), "beaver");
        put(&beaver.join("desktop-config.json"), r#"{"mode":"local"}"#);
        (dir, lib)
    }

    #[test]
    fn the_switch_takes_the_stage_and_sets_this_apps_own_items_aside() {
        let (dir, lib) = two_apps("switch");
        let job = staged(&dir, LIFER, BEAVER, &lib, "lifer");
        let stopped = std::cell::Cell::new(false);
        let started = std::cell::Cell::new(false);
        let stop = || stopped.set(true);
        let autostart = || started.set(true);
        let mut sw = switch_to(&dir, BEAVER, &stop, &|_| Ok(()));
        sw.autostart = &autostart;
        sw.source_autostart = true;
        switch(&job, &sw).unwrap();

        // Lifer is locked out by its marker and by the owner file; Beaver opens the library.
        assert_eq!(crate::handover::read(&job.source).unwrap().to, BEAVER);
        assert!(!opens(&job.source, &lib, LIFER) && opens(&job.target, &lib, BEAVER));
        assert!(stopped.get() && started.get());
        // The stage is in place, Beaver's own items are in one backup folder, thumbnails merged.
        let t = &job.target;
        assert_eq!(text(&t.join("app-data/postgres-data/PG_VERSION")), "lifer");
        assert_eq!(text(&t.join("app-data/secrets")), "lifer");
        assert!(
            t.join("app-data/thumb/b.webp").exists()
                && t.join("app-data/thumb/lifer.webp").exists()
        );
        let backups = crate::handover::backups_dir(t);
        let set: Vec<_> = std::fs::read_dir(&backups).unwrap().flatten().collect();
        assert_eq!(set.len(), 1);
        let backup = set[0].path();
        assert!(set[0]
            .file_name()
            .to_string_lossy()
            .ends_with(" before bring-over"));
        assert_eq!(
            text(&backup.join("app-data/postgres-data/PG_VERSION")),
            "beaver"
        );
        assert_eq!(text(&backup.join("app-data/server-link.json")), "beaver");
        assert!(
            !t.join("app-data/server-link.json").exists(),
            "Beaver's server link went with its database"
        );
        assert!(backup.join("desktop-config.json").exists());
        assert!(!job.work().exists());
        assert!(dir
            .join("cache")
            .join(BEAVER)
            .join("models/m.onnx")
            .exists());
        // Beaver opens Lifer's library in the same mode.
        let settings: serde_json::Value =
            serde_json::from_str(&text(&dir.join(format!("home/{BEAVER}/settings.json")))).unwrap();
        assert_eq!(settings["dataDir"], lib.to_string_lossy().as_ref());
        assert_eq!(settings["librarySeen"], lib.to_string_lossy().as_ref());
        let config = crate::store::read_config(t).unwrap();
        assert_eq!(
            config.data_dir.as_deref(),
            Some(lib.to_string_lossy().as_ref())
        );
        let state = job.read_state().unwrap();
        assert!(state.phase == Phase::Done && state.plugin && !state.owner_pending);
        assert_eq!(status(&job).phase, "done");
        // Lifer's folder only gained its marker; the original is untouched.
        assert_eq!(
            text(&job.source.join("app-data/postgres-data/PG_VERSION")),
            "lifer"
        );
        assert_eq!(text(&lib.join("Birds/heron.jpg")), "original");
        // A second bring-over finds nothing to do.
        assert_eq!(run(&job, &|_: &str| Ok(())), Ok(()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_crash_at_any_step_never_leaves_two_apps_able_to_open_the_library() {
        for crash in 0..=LAST_STEP {
            let (dir, lib) = two_apps(&format!("crash{crash}"));
            let job = staged(&dir, LIFER, BEAVER, &lib, "lifer");
            let stop_at = move |step: u8| {
                if step == crash {
                    Err("crash".to_string())
                } else {
                    Ok(())
                }
            };
            assert!(switch(&job, &switch_to(&dir, BEAVER, &|| {}, &stop_at)).is_err());
            // Both apps' startup checks, as they run after the crash.
            let lifer = opens(&job.source, &lib, LIFER);
            let beaver = opens(&job.target, &lib, BEAVER);
            assert!(!(lifer && beaver), "step {crash}: both could open it");
            if crash == 0 {
                // Before step 1 nothing changed: Lifer still opens, the stage waits.
                assert!(lifer);
                assert_eq!(job.read_state().unwrap().phase, Phase::Ready);
            }
            // Beaver's next start finishes the switch forward.
            recover_with(&job, &switch_to(&dir, BEAVER, &|| {}, &|_| Ok(()))).unwrap();
            if crash == 0 {
                assert_eq!(job.read_state().unwrap().phase, Phase::Ready);
                switch(&job, &switch_to(&dir, BEAVER, &|| {}, &|_| Ok(()))).unwrap();
            }
            assert_eq!(job.read_state().unwrap().phase, Phase::Done, "step {crash}");
            assert!(!opens(&job.source, &lib, LIFER) && opens(&job.target, &lib, BEAVER));
            assert_eq!(
                text(&job.target.join("app-data/postgres-data/PG_VERSION")),
                "lifer"
            );
            // Beaver's own items, and Lifer's old copy.
            let backups = backups(&job, BEAVER);
            assert_eq!(backups.len(), 2, "step {crash}: {backups:?}");
            assert_eq!(backups[1].id, OLD_COPY);
            let backup = crate::handover::backups_dir(&job.target).join(&backups[0].id);
            assert_eq!(
                text(&backup.join("app-data/postgres-data/PG_VERSION")),
                "beaver"
            );
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn lifer_opened_before_the_marker_was_written_means_copy_again() {
        let (dir, lib) = two_apps("stale");
        let job = staged(&dir, LIFER, BEAVER, &lib, "lifer");
        let crash = |step: u8| {
            if step == 1 {
                Err("crash".to_string())
            } else {
                Ok(())
            }
        };
        assert!(switch(&job, &switch_to(&dir, BEAVER, &|| {}, &crash)).is_err());
        // Lifer ran in between: its pg_control is new.
        put(
            &job.source.join("app-data/postgres-data/global/pg_control"),
            "ran",
        );
        recover_with(&job, &switch_to(&dir, BEAVER, &|| {}, &|_| Ok(()))).unwrap();
        assert_eq!(job.read_state().unwrap().phase, Phase::Ready);
        assert!(crate::handover::read(&job.source).is_none() && opens(&job.source, &lib, LIFER));
        assert_eq!(
            switch(&job, &switch_to(&dir, BEAVER, &|| {}, &|_| Ok(()))),
            Err(STALE.into())
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn move_back_then_bring_over_again_ends_with_one_owner_and_two_backups() {
        let dir = scratch("roundtrip");
        let lib = dir.join("Archive A/Family Trips");
        put(&lib.join("Birds/heron.jpg"), "original");
        crate::family::hand_library_to(&lib, &family_app(LIFER)).unwrap();
        put(
            &dir.join(LIFER).join("app-data/postgres-data/PG_VERSION"),
            "lifer",
        );
        // An empty Beaver (the picker path): nothing of its own to set aside.
        std::fs::create_dir_all(dir.join(BEAVER).join("app-data")).unwrap();
        let ok = |_: u8| Ok(());
        let over = staged(&dir, LIFER, BEAVER, &lib, "lifer");
        switch(&over, &switch_to(&dir, BEAVER, &|| {}, &ok)).unwrap();
        assert_eq!(backups(&over, BEAVER).len(), 1, "only Lifer's old copy");

        // Move back, run by Lifer from its moved page.
        let back = staged(&dir, BEAVER, LIFER, &lib, "beaver-edits");
        switch(&back, &switch_to(&dir, LIFER, &|| {}, &ok)).unwrap();
        assert!(
            crate::handover::read(&back.target).is_none(),
            "Lifer's marker cleared"
        );
        assert_eq!(crate::handover::read(&back.source).unwrap().to, LIFER);
        assert!(opens(&back.target, &lib, LIFER) && !opens(&back.source, &lib, BEAVER));
        assert_eq!(
            text(&back.target.join("app-data/postgres-data/PG_VERSION")),
            "beaver-edits"
        );
        let lifer_backups = backups(&back, LIFER);
        assert_eq!(lifer_backups.len(), 2, "{lifer_backups:?}");
        assert!(
            lifer_backups[0].id.ends_with(" before move back"),
            "{lifer_backups:?}"
        );

        // And over to Beaver again, from Beaver's moved page.
        let again = staged(&dir, LIFER, BEAVER, &lib, "lifer-again");
        switch(&again, &switch_to(&dir, BEAVER, &|| {}, &ok)).unwrap();
        assert!(crate::handover::read(&again.target).is_none());
        assert!(!opens(&again.source, &lib, LIFER) && opens(&again.target, &lib, BEAVER));
        assert_eq!(
            crate::family::library_owner(&lib).as_deref(),
            Some(BEAVER),
            "one owner"
        );
        let listed = backups(&again, BEAVER);
        assert_eq!(listed.len(), 2, "{listed:?}");
        assert_eq!(listed[1].id, OLD_COPY);
        assert_eq!(text(&lib.join("Birds/heron.jpg")), "original");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn removing_a_backup_never_touches_the_library() {
        let dir = scratch("remove");
        // An older Lifer kept its library inside its app data folder.
        let lifer = dir.join(LIFER);
        let lib = lifer.join("data");
        put(&lib.join("Birds/heron.jpg"), "original");
        put(&lifer.join("app-data/postgres-data/PG_VERSION"), "lifer");
        put(&lifer.join("app-data/thumb/1.webp"), "x");
        put(&lifer.join("app-data/database-backups/before.dump"), "x");
        put(&lifer.join("desktop-config.json"), r#"{"mode":"local"}"#);
        let marker = crate::handover::Marker {
            to: BEAVER.into(),
            library_folder: lib.clone(),
            at: 7,
            ..Default::default()
        };
        crate::handover::write(&lifer, &marker).unwrap();
        let job = staged(&dir, LIFER, BEAVER, &lib, "x");
        put(
            &crate::handover::backups_dir(&job.target)
                .join("2026-12-24 Beaver before bring-over/app-data/secrets"),
            "x",
        );
        let listed = backups(&job, BEAVER);
        assert_eq!(listed.len(), 2);
        // Its database and derived files only: not the library, the marker or the dumps.
        assert_eq!((listed[1].created_at, listed[1].bytes), (7, 6));
        // Only for the app it went to.
        assert_eq!(backups(&job, "app.example.other").len(), 1);

        for bad in ["..", "../app.lifer.desktop", "missing", ""] {
            assert!(remove_backup(&job, BEAVER, bad).is_err(), "{bad}");
        }
        remove_backup(&job, BEAVER, OLD_COPY).unwrap();
        assert!(!lifer.join("app-data/postgres-data").exists());
        assert!(!lifer.join("app-data/thumb").exists());
        assert_eq!(text(&lib.join("Birds/heron.jpg")), "original");
        // Lifer still opens to the moved page.
        assert_eq!(crate::handover::read(&lifer), Some(marker));
        assert!(lifer.join("desktop-config.json").exists());
        remove_backup(&job, BEAVER, "2026-12-24 Beaver before bring-over").unwrap();
        assert_eq!(backups(&job, BEAVER), Vec::new());
        assert!(remove_backup(&job, BEAVER, OLD_COPY).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn backup_folders_are_named_by_utc_date() {
        assert_eq!(date(0), "1970-01-01");
        assert_eq!(date(1_766_534_400), "2025-12-24");
        assert_eq!(date(951_782_400), "2000-02-29");
    }

    // ---- A real cluster: run with LIFER_BRING_OVER_PG set to a PostgreSQL install (bin/) whose
    // major is any; the job's major check uses the fixture's own. Prefer the app's bundled
    // server (resources/postgres): it lacks optional features such as XML that others have.
    //   LIFER_BRING_OVER_PG=<resources>/postgres cargo test --lib bring_over -- --ignored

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

    #[cfg(unix)]
    #[test]
    #[ignore = "set LIFER_BRING_OVER_PG to a PostgreSQL install folder"]
    fn a_server_a_crash_left_running_stops_before_its_folder_is_set_aside() {
        let (dir, lib) = two_apps("orphan");
        let mut job = staged(&dir, LIFER, BEAVER, &lib, "lifer");
        job.install = std::env::var_os("LIFER_BRING_OVER_PG").map(PathBuf::from);
        let resources = dir.join("resources");
        std::fs::create_dir_all(&resources).unwrap();
        std::os::unix::fs::symlink(job.install.as_ref().unwrap(), resources.join("postgres"))
            .unwrap();
        // Beaver's own server, running with nothing tracking it, as after a crash.
        let data = job.target.join("app-data/postgres-data");
        std::fs::remove_dir_all(&data).unwrap();
        let (pg, _) = tauri::async_runtime::block_on(crate::embedded_db::start_embedded_postgres(
            &job.target,
            &resources,
        ))
        .unwrap();
        std::mem::forget(pg);
        let pid = text(&data.join("postmaster.pid"));
        let pid = pid.lines().next().unwrap();
        let alive = || {
            std::process::Command::new("kill")
                .args(["-0", pid])
                .status()
                .is_ok_and(|s| s.success())
        };
        assert!(alive());
        switch(&job, &switch_to(&dir, BEAVER, &|| {}, &|_| Ok(()))).unwrap();
        let stopped = !alive();
        if !stopped {
            let _ = std::process::Command::new("kill").arg(pid).status();
        }
        assert!(stopped, "the set-aside server still runs");
        let _ = std::fs::remove_dir_all(&dir);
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
            "CREATE TABLE users (id uuid PRIMARY KEY, modes text[] NOT NULL DEFAULT '{{wildlife}}', modes_changed_at timestamptz, mode_filing_rules jsonb NOT NULL DEFAULT '{{}}');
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
    fn a_library_moving_back_into_lifer_shows_wildlife_only_there() {
        let dir = scratch("wildonly");
        let mut job = job_in(&dir, 0);
        lifer_fixture(&job);
        job.pg_major = pg_upgrade::data_major(&job.source_data()).unwrap();
        run(&job, &|_: &str| Ok(())).expect("the copy");
        query(
            &job,
            &job.stage(),
            "UPDATE users SET modes = '{wildlife,general}', modes_changed_at = '2026-01-01'",
        );
        wildlife_only(&job).unwrap();
        let modes = query(
            &job,
            &job.stage(),
            "SELECT array_to_string(modes, ',') || ' ' || (modes_changed_at > now() - interval '1 hour') \
             FROM users",
        );
        // Stamped, so a linked server's older choice doesn't sync General back.
        assert_eq!(modes, "wildlife true");
        // The photos in other modes stay.
        let general = "SELECT count(*) FROM captures_all WHERE domain = 'general'";
        assert_eq!(query(&job, &job.stage(), general), "1");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore = "set LIFER_BRING_OVER_PG to a PostgreSQL install folder"]
    fn a_check_resumed_after_a_quit_stops_the_copys_server_it_left_running() {
        let dir = scratch("recheck");
        let mut job = job_in(&dir, 0);
        lifer_fixture(&job);
        job.pg_major = pg_upgrade::data_major(&job.source_data()).unwrap();
        let no_migrations = |_: &str| Ok(());
        run(&job, &no_migrations).expect("the first run");
        // Quit mid-check: the copy's server still runs and the record says Verifying.
        query_keep(&job, &job.stage(), "SELECT 1", true);
        let staged = job.stage().join("app-data/postgres-data");
        assert!(staged.join("postmaster.pid").exists());
        let mut state = job.read_state().unwrap();
        state.phase = Phase::Verifying;
        job.write_state(&state).unwrap();
        let again = run(&job, &no_migrations);
        if staged.join("postmaster.pid").exists() {
            pg_upgrade::stop_server(&job.install.as_ref().unwrap().join("bin"), &staged);
        }
        again.expect("the resumed run");
        assert_eq!(job.read_state().unwrap().phase, Phase::Ready);
        let _ = std::fs::remove_dir_all(&dir);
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

        // The switch on a real stage: Beaver's own modes and filing rules come along.
        query(&job, &job.source, "UPDATE import_jobs SET state = 'done'");
        run(&job, &no_migrations).unwrap();
        let mut sw = switch_to(&dir, BEAVER, &|| {}, &|_| Ok(()));
        sw.own = Some(serde_json::json!({
            "modes": ["wildlife", "general"],
            "rules": { "general": { "pattern": "{year}" } },
        }));
        switch(&job, &sw).unwrap();
        assert_eq!(job.read_state().unwrap().phase, Phase::Done);
        let lib = job.source.join("data");
        assert!(!opens(&job.source, &lib, LIFER) && opens(&job.target, &lib, BEAVER));
        assert_eq!(
            query(
                &job,
                &job.target,
                "SELECT array_to_string(modes, ',') || ' ' || (modes_changed_at IS NOT NULL) || ' ' || \
                 (mode_filing_rules->'general'->>'pattern') FROM users"
            ),
            "wildlife,general true {year}"
        );
        let thumb = query(
            &job,
            &job.target,
            "SELECT thumb_path FROM photos ORDER BY id LIMIT 1",
        );
        assert!(
            thumb.starts_with(&new) && Path::new(&thumb).exists(),
            "{thumb}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn this_apps_own_photos_merge_after_the_switch_and_a_quit_resumes_the_merge() {
        use std::cell::{Cell, RefCell};
        let (dir, lib) = two_apps("merge");
        let job = staged(&dir, LIFER, BEAVER, &lib, "lifer");
        let mut sw = switch_to(&dir, BEAVER, &|| {}, &|_| Ok(()));
        sw.merge = true;
        switch(&job, &sw).unwrap();
        let state = job.read_state().unwrap();
        assert!(state.phase == Phase::Done && state.merging);
        assert_eq!(status(&job).phase, "merging");
        let backup = state.backup.unwrap();
        let before = snapshot(&backup);
        assert!(!before.is_empty());

        // Its backup stays while the merge reads it, and Move back waits.
        let id = backup.file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(remove_backup(&job, BEAVER, &id), Err(WAIT_FOR_MERGE.into()));
        assert!(merging(&job));

        let (starts, stops) = (Cell::new(0), Cell::new(0));
        let posts = RefCell::new(Vec::new());
        let answers = RefCell::new(Vec::<serde_json::Value>::new());
        let polls = Cell::new(0);
        let quit_at = Cell::new(Some(1));
        let start = |b: &Path| {
            assert_eq!(b, backup);
            starts.set(starts.get() + 1);
            Ok(format!(
                "postgres://postgres:pw@127.0.0.1:{}/lifer",
                5500 + starts.get()
            ))
        };
        let stop = |_: &Path| stops.set(stops.get() + 1);
        let post = |body: serde_json::Value| {
            posts.borrow_mut().push(body);
            Ok(())
        };
        let get = || Ok(answers.borrow_mut().remove(0));
        let wait = || {
            polls.set(polls.get() + 1);
            if quit_at.get() == Some(polls.get()) {
                Err("quit".to_string())
            } else {
                Ok(())
            }
        };
        let m = Merge {
            start: &start,
            stop: &stop,
            post: &post,
            get: &get,
            wait: &wait,
        };

        // A quit while the job runs: the spare server stops and the merge stays to do.
        merge(&job, &m).unwrap();
        assert_eq!((starts.get(), stops.get(), posts.borrow().len()), (1, 1, 1));
        assert!(merging(&job));
        let body = posts.borrow()[0].clone();
        assert_eq!(
            body["sourceUrl"],
            "postgres://postgres:pw@127.0.0.1:5501/lifer"
        );
        assert_eq!(
            body["sourceSecretsDir"],
            backup
                .join("app-data")
                .join("secrets")
                .to_string_lossy()
                .as_ref()
        );
        assert_eq!(
            body["sourceAppData"],
            job.target.join("app-data").to_string_lossy().as_ref()
        );

        // The next start: the server starts again and the job resumes, through an API restart.
        quit_at.set(None);
        let summary = serde_json::json!({ "added": 12400, "alreadyThere": 35, "keptBoth": [], "reconnect": [] });
        *answers.borrow_mut() = vec![
            serde_json::json!({ "running": true, "processed": 3, "total": 90, "result": null, "error": null }),
            serde_json::json!({ "running": false, "result": null, "error": null }),
            serde_json::json!({ "running": false, "result": summary, "error": null }),
        ];
        merge(&job, &m).unwrap();
        assert_eq!((starts.get(), stops.get(), posts.borrow().len()), (2, 2, 3));
        assert!(!merging(&job));
        let done = status(&job);
        assert_eq!(done.phase, "done");
        assert_eq!(done.summary.as_ref().unwrap()["added"], 12400);
        assert!(done.summary.unwrap()["broughtOverAt"].as_u64().unwrap() > 0);
        // Nothing more to do, and the backup was only read.
        merge(&job, &m).unwrap();
        assert_eq!(starts.get(), 2);
        assert_eq!(snapshot(&backup), before);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_merge_the_api_refuses_waits_with_its_reason_and_stops_the_server() {
        let (dir, lib) = two_apps("merge-refused");
        let job = staged(&dir, LIFER, BEAVER, &lib, "lifer");
        let mut sw = switch_to(&dir, BEAVER, &|| {}, &|_| Ok(()));
        sw.merge = true;
        switch(&job, &sw).unwrap();
        let stops = std::cell::Cell::new(0);
        let m = Merge {
            start: &|_| Ok("postgres://postgres:pw@127.0.0.1:5501/lifer".into()),
            stop: &|_| stops.set(stops.get() + 1),
            // A job already running (an earlier start's) is carried on with.
            post: &|_| Err("/library/merge: 409 Conflict".into()),
            get: &|| {
                Ok(
                    serde_json::json!({ "running": false, "error": "The two libraries are on different versions." }),
                )
            },
            wait: &|| Ok(()),
        };
        merge(&job, &m).unwrap();
        assert_eq!(stops.get(), 1);
        let s = status(&job);
        assert_eq!(s.phase, "merging");
        assert_eq!(
            s.error.as_deref(),
            Some("The two libraries are on different versions.")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_merge_server_is_read_only_and_its_url_takes_any_password() {
        assert!(merge_server_options(5433).contains("-c default_transaction_read_only=on"));
        let url = merge_url("p@ss/w?rd#1", 5433);
        let parsed = url::Url::parse(&url).unwrap();
        assert_eq!(parsed.host_str(), Some("127.0.0.1"));
        assert_eq!(parsed.port(), Some(5433));
        assert_eq!(parsed.path(), "/lifer");
        assert!(parsed.query().is_none() && parsed.fragment().is_none());
        assert_eq!(parsed.password(), Some("p%40ss%2Fw%3Frd%231"));
    }
}
