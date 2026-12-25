// Spawns and supervises the Lifer API as a Node sidecar. apps/api is a plain Fastify server
// configured by env vars, with nothing desktop-specific.
use crate::embedded_db;
use postgresql_embedded::PostgreSQL;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

pub const LOCAL_PORT: u16 = 4310;
/// start_api's error when a newer Lifer already updated this library's database (migrate.ts exit 3).
pub const NEWER_LIBRARY: &str = "newer-library";

// Unexpected mid-session crashes are restarted at most this many times per window before the
// crash dialog is shown.
const MAX_RESTARTS: usize = 2;
const RESTART_WINDOW: Duration = Duration::from_secs(5 * 60);
// Generous, since a big library's migration can take a while, but a hung one must not block
// startup forever. Counted from the end of the backup before it.
const MIGRATION_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const BACKUP_STALL: Duration = Duration::from_secs(10 * 60);
// The first launch creates and migrates the database before the API answers.
const LOCAL_API_TIMEOUT: Duration = Duration::from_secs(120);
// A hung API never exits, so once it has answered it's asked every HEALTH_EVERY and ended when
// it stays silent past its own freeze limit (eventLoopWatchdog.ts) plus a margin: a backstop for
// when its own watchdog couldn't act. That watchdog's pause has no long-running users, so the
// longer limit covers deliberate work too.
const HEALTH_EVERY: Duration = Duration::from_secs(15);
const HEALTH_TIMEOUT: Duration = Duration::from_secs(5);
const FREEZE_DEFAULT_SECS: f64 = 120.0;
const FREEZE_MIN_SECS: f64 = 30.0;
const FREEZE_MARGIN_SECS: f64 = 30.0;
// The sidecar's output, started over once it passes this at a spawn.
const API_LOG_MAX: u64 = 5 * 1024 * 1024;
// Inherited from the user's shell, these could switch off the API's launch-token gate.
// DATABASE_URL would point the API at a foreign database; dev builds re-add it in start_api.
const STRIPPED_ENV: &[&str] = &[
    "LIFER_ALLOW_UNTOKENED_DESKTOP",
    "NODE_OPTIONS",
    "DATABASE_URL",
];

// A panic while a lock was held mustn't take every later stop or restart down with it: the
// guarded values stay usable.
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub struct RunningChild {
    child: CommandChild,
    // Per-child, so a deliberate stop of one child can't be confused with a crash of the next.
    stopping: Arc<AtomicBool>,
}

#[derive(Clone)]
struct SpawnSpec {
    api_dir: PathBuf,
    envs: HashMap<String, String>,
    args: Vec<String>,
}

#[derive(Default)]
pub struct ApiState {
    child: Mutex<Option<RunningChild>>,
    // The one-off migration run, so quitting during it doesn't orphan it.
    migration_child: Mutex<Option<CommandChild>>,
    spawn_spec: Mutex<Option<SpawnSpec>>,
    restarts: Mutex<Vec<Instant>>,
    // Last 4KB of stderr, for the crash dialog.
    pub recent_stderr: Mutex<String>,
    // Embedded Postgres for local mode, kept for the app's lifetime so stop_api() can shut it
    // down and a second start_api() reuses it.
    pub postgres: Mutex<Option<PostgreSQL>>,
    // Held for the whole of start_api, so a second caller can't find the first one's Postgres
    // half started and stop it.
    start_lock: tauri::async_runtime::Mutex<()>,
}

pub(crate) fn resources_root(app: &AppHandle) -> PathBuf {
    // `tauri dev` has no bundled resources, so use the folder prepare-resources stages.
    match app.path_resolver_resource_dir() {
        Some(dir) if dir.join("api").exists() => dir,
        _ => PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources-staging"),
    }
}

trait PathResolverExt {
    fn path_resolver_resource_dir(&self) -> Option<PathBuf>;
}
impl PathResolverExt for AppHandle {
    fn path_resolver_resource_dir(&self) -> Option<PathBuf> {
        use tauri::Manager;
        self.path().resource_dir().ok().map(|dir| plain_path(&dir))
    }
}

// Tauri canonicalizes the app's path, which on Windows adds a \\?\ prefix that PostgreSQL's
// initdb can't follow to find postgres.exe. dunce drops it when the path is fine without it.
pub(crate) fn plain_path(dir: &std::path::Path) -> PathBuf {
    dunce::simplified(dir).to_path_buf()
}

// Dev convenience: copies the repo checkout's offline map into the app data dir. Gated on that
// relative path existing, which is never true for an end-user install.
fn ensure_dev_map(app_data_dir: &std::path::Path) {
    let dev_map = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../data/lifer/maps/world-z8.pmtiles");
    let dest_dir = app_data_dir.join("app-data").join("maps");
    let dest_map = dest_dir.join("world-z8.pmtiles");
    if !dev_map.exists() || dest_map.exists() {
        return;
    }
    if std::fs::create_dir_all(&dest_dir).is_ok() {
        let _ = std::fs::copy(&dev_map, &dest_map);
    }
}

enum LocalApi {
    Absent,
    Ours,
    // Another launch's API, or an older API that predates launchId.
    Foreign,
}

async fn probe_local_api() -> LocalApi {
    #[derive(serde::Deserialize)]
    struct Health {
        #[serde(rename = "launchId")]
        launch_id: Option<String>,
    }
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
    else {
        return LocalApi::Absent;
    };
    let Ok(res) = client
        .get(format!("http://127.0.0.1:{LOCAL_PORT}/health"))
        .send()
        .await
    else {
        return LocalApi::Absent;
    };
    match res.json::<Health>().await {
        Ok(Health {
            launch_id: Some(id),
        }) if id == crate::local_credential::launch_id() => LocalApi::Ours,
        _ => LocalApi::Foreign,
    }
}

pub async fn local_api_is_ours() -> bool {
    matches!(probe_local_api().await, LocalApi::Ours)
}

// Only this launch's API gets the window and the launch token: another program that took the
// port answers HTTP too, while our child dies on EADDRINUSE.
async fn wait_until_ours(app: &AppHandle) -> Result<(), String> {
    use tauri::Manager;
    let start = Instant::now();
    loop {
        if local_api_is_ours().await {
            return Ok(());
        }
        if lock(&app.state::<ApiState>().child).is_none() {
            return Err(crate::named("Lifer's backend stopped before it was ready."));
        }
        if start.elapsed() > LOCAL_API_TIMEOUT {
            return Err(crate::named(&format!(
                "Lifer's backend didn't start in time. If another program is using port {LOCAL_PORT}, quit it and open Lifer again."
            )));
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

fn dev_database_url(var: Option<String>) -> Option<String> {
    var.filter(|_| cfg!(debug_assertions))
}

// The child gets the user's environment minus STRIPPED_ENV.
fn child_env(vars: impl Iterator<Item = (String, String)>) -> HashMap<String, String> {
    vars.filter(|(k, _)| !STRIPPED_ENV.contains(&k.as_str()))
        .collect()
}

// Waits for a previous launch's API to exit (it exits once its stdin closes) so the new child
// doesn't die on EADDRINUSE.
async fn wait_for_port_free(timeout: Duration) -> Result<(), String> {
    let start = Instant::now();
    loop {
        let absent = matches!(probe_local_api().await, LocalApi::Absent);
        if absent && std::net::TcpListener::bind(("127.0.0.1", LOCAL_PORT)).is_ok() {
            return Ok(());
        }
        if start.elapsed() > timeout {
            return Err(crate::named(&format!(
                "Another program (possibly an earlier copy of Lifer) is still using port {LOCAL_PORT}. Quit it and open Lifer again."
            )));
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

const API_PID_FILE: &str = "api.pid";

// An API whose event loop is stuck (say on a hung network drive) never sees its stdin close, so it
// outlives a force-quit and holds the port. End it if the last recorded API is still alive and its
// parent is no longer a Lifer (launchd, init or a Linux subreaper took it), so a second open copy
// of Lifer never loses its live server.
#[cfg(unix)]
fn kill_orphaned_api(app_data_dir: &Path) {
    let ps = |pid: &str, fields: &str| {
        std::process::Command::new(embedded_db::PS)
            .args(["-p", pid, "-o", fields])
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .unwrap_or_default()
    };
    let Ok(pid) = std::fs::read_to_string(app_data_dir.join(API_PID_FILE)) else {
        return;
    };
    let Ok(pid) = pid.trim().parse::<i32>() else {
        return;
    };
    let api = ps(&pid.to_string(), "ppid=,command=");
    let Some((ppid, command)) = api.trim().split_once(char::is_whitespace) else {
        return;
    };
    let own_name = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
        .unwrap_or_default();
    if is_orphaned_api(command, &ps(ppid, "comm="), &own_name) {
        eprintln!("[api] ending a Lifer server (pid {pid}) left running by a previous launch");
        // SAFETY: plain kill(2) on a pid just confirmed to be our orphaned sidecar.
        unsafe { libc::kill(pid, libc::SIGKILL) };
    }
}
// The job object (winjob.rs) already ends the API with the app on Windows.
#[cfg(not(unix))]
fn kill_orphaned_api(_app_data_dir: &Path) {}

// `command`: the recorded pid's command line. `parent_comm`: its parent's `ps -o comm=`.
#[cfg(unix)]
fn is_orphaned_api(command: &str, parent_comm: &str, own_name: &str) -> bool {
    let parent = Path::new(parent_comm.trim())
        .file_name()
        .map(|n| n.to_string_lossy())
        .unwrap_or_default();
    command.contains(crate::NODE_SIDECAR)
        && command.trim_end().ends_with("api/dist/index.js")
        && !own_name.is_empty()
        && parent != own_name
}

/// Starts the local API (and its database) unless it's already running, and returns once it
/// answers as this launch's own.
pub async fn start_api(app: &AppHandle, data_dir: Option<String>) -> Result<(), String> {
    use tauri::Manager;
    let state = app.state::<ApiState>();
    let _starting = state.start_lock.lock().await;

    // Started by an earlier caller, or restarting after a crash.
    if lock(&state.child).is_some() {
        return wait_until_ours(app).await;
    }
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Couldn't resolve app data dir: {e}"))?;
    match probe_local_api().await {
        LocalApi::Ours => return Ok(()),
        LocalApi::Absent | LocalApi::Foreign => {
            kill_orphaned_api(&app_data_dir);
            wait_for_port_free(Duration::from_secs(20)).await?
        }
    }

    let resources = resources_root(app);
    let api_dir = resources.join("api");
    let web_dist = resources.join("web");
    ensure_dev_map(&app_data_dir);

    let mut envs = child_env(std::env::vars());
    envs.insert("PORT".into(), LOCAL_PORT.to_string());
    envs.insert("NODE_ENV".into(), "production".into());
    envs.insert("SINGLE_USER_MODE".into(), "1".into());
    // Node's default 4 fs threads let slow network-share checks starve thumbnail reads.
    envs.insert("UV_THREADPOOL_SIZE".into(), "16".into());
    // A force-quit skips our exit handlers, but the OS still closes the sidecar's stdin pipe (held
    // by its CommandChild), and with this set the sidecar exits when it does.
    envs.insert("LIFER_PARENT_STDIN".into(), "1".into());
    // The desktop credential (secret) and the per-launch id /health echoes (not secret); see
    // local_credential.rs.
    envs.insert(
        "LIFER_LAUNCH_TOKEN".into(),
        crate::local_credential::launch_token().to_string(),
    );
    envs.insert(
        "LIFER_SHELL_TOKEN".into(),
        crate::local_credential::shell_token().to_string(),
    );
    envs.insert(
        "LIFER_LAUNCH_ID".into(),
        crate::local_credential::launch_id().to_string(),
    );
    envs.insert(
        "WEB_DIST_DIR".into(),
        web_dist.to_string_lossy().into_owned(),
    );
    // The API fills an empty catalog from this copy (seedCatalogIfEmpty), tolerating a seed
    // published before the latest migrations; it downloads one when the folder has none.
    envs.insert(
        "LIFER_BUNDLED_CATALOG_SEED_DIR".into(),
        resources
            .join("catalog-seed")
            .to_string_lossy()
            .into_owned(),
    );
    // Rolling "map-latest" release, so a map update needs no app release. An env override wins.
    envs
        .entry("MAP_DOWNLOAD_URL".into())
        .or_insert_with(|| "https://github.com/Sparklysparkspark/lifer-app/releases/download/map-latest/world-z8.pmtiles".into());
    let mut resolved_data_dir = data_dir.unwrap_or_else(|| crate::commands::local_library_dir(app));
    envs.insert("LIFER_APP_BUILD".into(), crate::APP_BUILD.into());
    // The API's settings.json folder (localSettings.ts): ~/.lifer, or Beaver's own ~/.beaver.
    let settings_dir = app
        .path()
        .home_dir()
        .ok()
        .map(|home| home.join(crate::SETTINGS_DIR));
    if let Some(dir) = &settings_dir {
        envs.insert(
            "LIFER_SETTINGS_DIR".into(),
            dir.to_string_lossy().into_owned(),
        );
    }
    let api_settings = settings_dir
        .and_then(|dir| std::fs::read_to_string(dir.join("settings.json")).ok())
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok());
    if let Some(moved_to) = api_settings
        .as_ref()
        .and_then(|s| library_moved_to(&resolved_data_dir, s))
    {
        eprintln!("[api] the library moved to {moved_to}; opening it there");
        follow_moved_library(&app_data_dir, &resolved_data_dir, &moved_to);
        resolved_data_dir = moved_to;
    }
    // Before the database starts: a library another app of the family owns stays closed.
    crate::family::check_library_owner(app, Path::new(&resolved_data_dir))?;
    envs.insert("DATA_DIR".into(), resolved_data_dir);
    // An explicit DATABASE_URL wins in debug builds only, so a released app never skips its own
    // database and migrations. Otherwise use embedded Postgres, reusing one already started here.
    let already_running_url = {
        let guard = lock(&state.postgres);
        guard.as_ref().map(embedded_db::connection_url)
    };
    let database_url = if let Some(url) = dev_database_url(std::env::var("DATABASE_URL").ok()) {
        url
    } else if let Some(url) = already_running_url {
        url
    } else {
        crate::pg_upgrade::report_setup("Creating your library's database…", 0.02);
        let (postgresql, url) = embedded_db::start_embedded_postgres(&app_data_dir, &resources)
            .await
            .map_err(|e| format!("Couldn't start the embedded database: {e}"))?;
        crate::pg_upgrade::report_setup("Preparing the database…", 0.06);
        let backups = migration_backups(&postgresql, &app_data_dir);
        run_migrations(app, &resources, &url, backups).await?;
        *lock(&state.postgres) = Some(postgresql);
        crate::pg_upgrade::report_setup(&crate::named("Starting Lifer…"), 0.97);
        url
    };
    envs.insert("DATABASE_URL".into(), database_url);
    // Lets the sidecar's parent watchdog stop the embedded Postgres if this app is killed.
    if let Some((pg_ctl, pg_data)) = lock(&state.postgres)
        .as_ref()
        .map(embedded_db::pg_ctl_and_data_dir)
    {
        envs.insert("LIFER_PG_CTL".into(), pg_ctl.to_string_lossy().into_owned());
        envs.insert(
            "LIFER_PG_DATA".into(),
            pg_data.to_string_lossy().into_owned(),
        );
    }
    // Shared app assets (offline basemap, reference-photo cache), independent of DATA_DIR.
    envs.insert(
        "APP_DATA_DIR".into(),
        app_data_dir.join("app-data").to_string_lossy().into_owned(),
    );
    // Models and the GPU runtime, in the OS cache folder (model_cache.rs).
    envs.insert(
        "LIFER_CACHE_DIR".into(),
        crate::model_cache::prepare(app)?
            .to_string_lossy()
            .into_owned(),
    );

    // The compiled server (apps/api/scripts/build.mjs).
    let entry = api_dir.join("dist").join("index.js");

    let spec = SpawnSpec {
        api_dir,
        envs,
        args: vec![entry.to_string_lossy().into_owned()],
    };
    *lock(&state.spawn_spec) = Some(spec.clone());
    lock(&state.restarts).clear();
    spawn_child(app, &spec)?;
    wait_until_ours(app).await
}

// DATA_DIR from this shell beats the API's own settings.json, so a library move the shell never
// heard about (quit after the copy, or a relink that failed) would reopen the emptied old folder.
// `settings` is the API's settings.json in SETTINGS_DIR (localSettings.ts).
fn library_moved_to(configured: &str, settings: &serde_json::Value) -> Option<String> {
    let migration = &settings["migration"];
    // Once copied, startup recovery relinks the records to `to`, so that is the library.
    if migration["copied"] == true {
        return migration["to"]
            .as_str()
            .filter(|to| *to != configured)
            .map(str::to_owned);
    }
    if !migration.is_null() {
        return None;
    }
    // A finished move: only followed while the old folder is empty, or gone from a place that is
    // still there, so an unplugged library drive is never swapped for another folder.
    let saved = settings["dataDir"].as_str().filter(|d| *d != configured)?;
    let has_entries = |dir: &Path| {
        std::fs::read_dir(dir)
            .map(|mut entries| entries.next().is_some())
            .unwrap_or(false)
    };
    let old = Path::new(configured);
    let old_emptied = if old.exists() {
        !has_entries(old)
    } else {
        old.parent().is_some_and(Path::is_dir)
    };
    (old_emptied && has_entries(Path::new(saved))).then(|| saved.to_owned())
}

fn follow_moved_library(app_data_dir: &Path, old: &str, new: &str) {
    let Some(mut config) = crate::store::read_config(app_data_dir) else {
        return;
    };
    for dir in [&mut config.data_dir, &mut config.last_local_data_dir] {
        if dir.as_deref() == Some(old) {
            *dir = Some(new.to_owned());
        }
    }
    if let Err(e) = crate::store::write_config(app_data_dir, &config) {
        eprintln!("[api] couldn't save the moved library folder: {e}");
    }
}

fn spawn_child(app: &AppHandle, spec: &SpawnSpec) -> Result<(), String> {
    use tauri::Manager;
    let (mut rx, child) = app
        .shell()
        .sidecar(crate::NODE_SIDECAR)
        .map_err(|e| format!("Couldn't resolve the node sidecar: {e}"))?
        .current_dir(&spec.api_dir)
        .env_clear()
        .envs(spec.envs.clone())
        .args(spec.args.clone())
        .spawn()
        .map_err(|e| format!("Couldn't start the API: {e}"))?;
    crate::winjob::adopt(child.pid());
    if let Ok(dir) = app.path().app_data_dir() {
        let _ = std::fs::write(dir.join(API_PID_FILE), child.pid().to_string());
    }

    let stopping = Arc::new(AtomicBool::new(false));
    *lock(&app.state::<ApiState>().child) = Some(RunningChild {
        child,
        stopping: stopping.clone(),
    });

    watch_liveness(
        app.clone(),
        stopping.clone(),
        spec.envs
            .get("LIFER_FREEZE_RESTART_SECONDS")
            .map(String::as_str),
    );
    let mut log = open_api_log(app);
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            if let (Some(file), CommandEvent::Stdout(line) | CommandEvent::Stderr(line)) =
                (log.as_mut(), &event)
            {
                use std::io::Write;
                let _ = file.write_all(line);
            }
            match event {
                CommandEvent::Stdout(line) => {
                    print!("[api] {}", String::from_utf8_lossy(&line));
                }
                CommandEvent::Stderr(line) => {
                    let text = String::from_utf8_lossy(&line).into_owned();
                    eprint!("[api] {text}");
                    let state = app_handle.state::<ApiState>();
                    let mut buf = lock(&state.recent_stderr);
                    buf.push_str(&text);
                    if buf.len() > 4000 {
                        // Cut on a char boundary; split_off panics mid-codepoint.
                        let mut cut = buf.len() - 4000;
                        while !buf.is_char_boundary(cut) {
                            cut += 1;
                        }
                        *buf = buf.split_off(cut);
                    }
                }
                CommandEvent::Terminated(payload) => {
                    // Even a clean exit is a crash unless stop_api() asked for it.
                    let code = payload.code.unwrap_or(-1);
                    if !stopping.load(Ordering::SeqCst) {
                        handle_unexpected_exit(&app_handle, &stopping, code).await;
                    }
                }
                _ => {}
            }
        }
    });

    Ok(())
}

// The terminal is gone in a packaged app, so the API's output is kept where a bug report can find it.
fn open_api_log(app: &AppHandle) -> Option<std::fs::File> {
    use tauri::Manager;
    let dir = app.path().app_log_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    let path = dir.join("api.log");
    let full = std::fs::metadata(&path).is_ok_and(|m| m.len() > API_LOG_MAX);
    let mut options = std::fs::OpenOptions::new();
    options.create(true);
    if full {
        options.write(true).truncate(true);
    } else {
        options.append(true);
    }
    options.open(path).ok()
}

/// Misses in a row that end the API, read as the API reads LIFER_FREEZE_RESTART_SECONDS; None
/// when that turns its restarts off (0 or not a number).
fn misses_allowed(freeze_secs: Option<&str>) -> Option<u32> {
    let secs = match freeze_secs.map(str::trim) {
        None | Some("") => FREEZE_DEFAULT_SECS,
        Some(raw) => raw
            .parse::<f64>()
            .ok()
            .filter(|s| s.is_finite() && *s > 0.0)?,
    };
    let limit = secs.max(FREEZE_MIN_SECS) + FREEZE_MARGIN_SECS;
    Some((limit / HEALTH_EVERY.as_secs_f64()).ceil() as u32)
}

struct Liveness {
    limit: u32,
    answered_once: bool,
    misses: u32,
}

impl Liveness {
    /// Whether to end the API. Misses only count once it has answered (startup can be slow), and
    /// a sleep since the last check starts the count over.
    fn should_end(&mut self, answered: bool, slept: bool) -> bool {
        if answered {
            self.answered_once = true;
            self.misses = 0;
            return false;
        }
        if slept {
            self.misses = 0;
        }
        if !self.answered_once {
            return false;
        }
        self.misses += 1;
        self.misses >= self.limit
    }
}

// Ends with its child: a stop or restart swaps the child out of the slot, so this never ends a
// child it wasn't started for. Database upgrades and migrations finish before any child spawns.
fn watch_liveness(app: AppHandle, stopping: Arc<AtomicBool>, freeze_secs: Option<&str>) {
    use tauri::Manager;
    let Some(limit) = misses_allowed(freeze_secs) else {
        return;
    };
    tauri::async_runtime::spawn(async move {
        let Ok(client) = reqwest::Client::builder().timeout(HEALTH_TIMEOUT).build() else {
            return;
        };
        let url = format!("http://127.0.0.1:{LOCAL_PORT}/health");
        let ours = |app: &AppHandle| {
            lock(&app.state::<ApiState>().child)
                .as_ref()
                .is_some_and(|c| Arc::ptr_eq(&c.stopping, &stopping))
        };
        let mut liveness = Liveness {
            limit,
            answered_once: false,
            misses: 0,
        };
        let mut last = std::time::SystemTime::now();
        loop {
            tokio::time::sleep(HEALTH_EVERY).await;
            if stopping.load(Ordering::SeqCst) || !ours(&app) {
                return;
            }
            // The wall clock runs on through a sleep; the timer above doesn't.
            let now = std::time::SystemTime::now();
            let slept =
                now.duration_since(last).unwrap_or_default() > HEALTH_EVERY * 2 + HEALTH_TIMEOUT;
            last = now;
            // Any answer means its event loop is running.
            let answered = client.get(&url).send().await.is_ok();
            if !liveness.should_end(answered, slept) {
                continue;
            }
            let state = app.state::<ApiState>();
            // Left in its slot, as a crash leaves it, so its exit runs the usual restart (then the
            // crash dialog if it keeps happening) and no other start spawns a second one meanwhile.
            let pid = lock(&state.child)
                .as_ref()
                .filter(|c| Arc::ptr_eq(&c.stopping, &stopping))
                .map(|c| c.child.pid());
            if let Some(pid) = pid {
                let note = crate::named("Lifer's backend stopped answering, so it was ended.\n");
                eprint!("[api] {note}");
                lock(&state.recent_stderr).push_str(&note);
                kill_children(pid);
                // SAFETY: plain kill(2) on our own sidecar's pid.
                #[cfg(unix)]
                unsafe {
                    libc::kill(pid as libc::pid_t, libc::SIGKILL)
                };
            }
            return;
        }
    });
}

async fn handle_unexpected_exit(app: &AppHandle, stopping: &Arc<AtomicBool>, code: i32) {
    use tauri::Manager;
    let state = app.state::<ApiState>();
    let can_restart = {
        let mut restarts = lock(&state.restarts);
        restarts.retain(|t| t.elapsed() < RESTART_WINDOW);
        let ok = restarts.len() < MAX_RESTARTS;
        if ok {
            restarts.push(Instant::now());
        }
        ok
    };
    let spec = lock(&state.spawn_spec).clone();
    let mut failure = format!("The backend process exited with code {code}.");
    if let (true, Some(spec)) = (can_restart, spec) {
        eprintln!("[api] backend exited with code {code}, restarting");
        tokio::time::sleep(Duration::from_secs(1)).await;
        // stop_api() may have run during the sleep (mode switch or quit): don't resurrect.
        if stopping.load(Ordering::SeqCst) {
            return;
        }
        match spawn_child(app, &spec) {
            Ok(()) => return,
            Err(e) => failure = format!("{failure} Restarting it failed: {e}"),
        }
    }
    // Given up on: a later start_api() starts afresh instead of waiting on this child.
    {
        let mut slot = lock(&state.child);
        if slot
            .as_ref()
            .is_some_and(|c| Arc::ptr_eq(&c.stopping, stopping))
        {
            *slot = None;
        }
    }
    let stderr = lock(&state.recent_stderr).clone();
    let detail = if stderr.trim().is_empty() {
        "No error output was captured.".to_string()
    } else {
        stderr
    };
    let _ = app.emit("api-crashed", format!("{failure}\n\n{detail}"));
}

// migrate.js dumps the database with the bundled pg_dump before applying any migration to an
// existing one. None in a dev build without bundled Postgres tools, where it just migrates.
fn migration_backups(postgresql: &PostgreSQL, app_data_dir: &Path) -> Option<(PathBuf, PathBuf)> {
    let (pg_ctl, _) = embedded_db::pg_ctl_and_data_dir(postgresql);
    let exe = if cfg!(windows) {
        "pg_dump.exe"
    } else {
        "pg_dump"
    };
    let pg_dump = pg_ctl.with_file_name(exe);
    pg_dump.is_file().then(|| {
        (
            pg_dump,
            app_data_dir.join("app-data").join("database-backups"),
        )
    })
}

// apps/api doesn't run migrations itself, so run data-pipeline's migrate.ts as a one-off sidecar
// before starting the API. Idempotent via schema_migrations.
pub(crate) async fn run_migrations(
    app: &AppHandle,
    resources: &Path,
    database_url: &str,
    backups: Option<(PathBuf, PathBuf)>,
) -> Result<(), String> {
    use tauri::Manager;
    let migrate_entry = resources
        .join("node_modules")
        .join("data-pipeline")
        .join("dist")
        .join("migrate.js");

    let mut envs = child_env(std::env::vars());
    envs.insert("DATABASE_URL".into(), database_url.to_string());
    let backup_dir = backups.as_ref().map(|(_, dir)| dir.clone());
    if let Some((pg_dump, dir)) = backups {
        envs.insert(
            "LIFER_PG_DUMP".into(),
            pg_dump.to_string_lossy().into_owned(),
        );
        envs.insert(
            "LIFER_DB_BACKUP_DIR".into(),
            dir.to_string_lossy().into_owned(),
        );
    }

    let (mut rx, child) = app
        .shell()
        .sidecar(crate::NODE_SIDECAR)
        .map_err(|e| format!("Couldn't resolve the node sidecar for migrations: {e}"))?
        .env_clear()
        .envs(envs)
        .args([migrate_entry.to_string_lossy().into_owned()])
        .spawn()
        .map_err(|e| format!("Couldn't run database migrations: {e}"))?;
    crate::winjob::adopt(child.pid());
    let state = app.state::<ApiState>();
    *lock(&state.migration_child) = Some(child);

    // A big library's backup can take far longer than any deadline, so until migrate prints its
    // first line (it is silent until the backup is done) only a backup that stops growing is
    // given up on.
    let mut stderr_output = String::new();
    let mut deadline: Option<Instant> = None;
    let mut backup_bytes = 0;
    let mut last_growth = Instant::now();
    let outcome = loop {
        match tokio::time::timeout(Duration::from_secs(5), rx.recv()).await {
            Ok(Some(CommandEvent::Stdout(_))) => {
                deadline.get_or_insert_with(|| Instant::now() + MIGRATION_TIMEOUT);
            }
            Ok(Some(CommandEvent::Stderr(line))) => {
                stderr_output.push_str(&String::from_utf8_lossy(&line))
            }
            Ok(Some(CommandEvent::Terminated(payload))) => {
                break match payload.code {
                    Some(0) => Ok(()),
                    Some(3) => {
                        eprintln!("[migrate] {stderr_output}");
                        Err(NEWER_LIBRARY.to_string())
                    }
                    code => Err(format!(
                        "Database migrations failed (exit code {code:?}):\n{stderr_output}"
                    )),
                };
            }
            Ok(None) => {
                break Err(format!(
                    "Database migrations stopped without reporting a result:\n{stderr_output}"
                ))
            }
            Ok(Some(_)) | Err(_) => {}
        }
        if let Some(deadline) = deadline {
            if Instant::now() >= deadline {
                kill_with_children(lock(&state.migration_child).take());
                break Err(format!(
                    "Database migrations didn't finish within {} minutes.",
                    MIGRATION_TIMEOUT.as_secs() / 60
                ));
            }
            continue;
        }
        let bytes = backup_dir
            .as_deref()
            .map(crate::pg_upgrade::bytes_at)
            .unwrap_or(0);
        if bytes != backup_bytes {
            backup_bytes = bytes;
            last_growth = Instant::now();
        } else if last_growth.elapsed() >= BACKUP_STALL {
            kill_with_children(lock(&state.migration_child).take());
            break Err(format!(
                "The database backup before updating made no progress for {} minutes.",
                BACKUP_STALL.as_secs() / 60
            ));
        }
    };
    lock(&state.migration_child).take();
    outcome
}

#[cfg(unix)]
const PKILL: &str = if cfg!(target_os = "macos") {
    "/usr/bin/pkill"
} else {
    "pkill"
};

// Killing node alone would leave the pg_dump it started running.
fn kill_with_children(child: Option<CommandChild>) {
    let Some(child) = child else {
        return;
    };
    kill_children(child.pid());
    let _ = child.kill();
}

// On Windows this ends `pid` itself too.
fn kill_children(pid: u32) {
    let pid = pid.to_string();
    #[cfg(unix)]
    let _ = crate::pg_upgrade::command(Path::new(PKILL))
        .args(["-KILL", "-P", &pid])
        .status();
    #[cfg(windows)]
    let _ = crate::pg_upgrade::command(Path::new("taskkill"))
        .args(["/F", "/T", "/PID", &pid])
        .status();
}

pub async fn stop_api_async(app: &AppHandle) {
    use tauri::Manager;
    let state = app.state::<ApiState>();
    let taken = lock(&state.child).take();
    if let Some(running) = taken {
        running.stopping.store(true, Ordering::SeqCst);
        let _ = running.child.kill();
    }
    kill_with_children(lock(&state.migration_child).take());
    let taken_postgres = lock(&state.postgres).take();
    if let Some(postgresql) = taken_postgres {
        if tokio::time::timeout(Duration::from_secs(10), postgresql.stop())
            .await
            .is_err()
        {
            eprintln!("[stop_api] embedded postgres didn't stop within 10s, proceeding anyway");
        }
    }
}

// Blocking wrapper for sync callers (menu, exit, updater drop hook). Runs on its own thread so
// block_on is never nested inside the async runtime, which panics.
pub fn stop_api(app: &AppHandle) {
    let app = app.clone();
    let _ = std::thread::spawn(move || tauri::async_runtime::block_on(stop_api_async(&app))).join();
}

// Held in the app's resource table: the updater's pre-install exit hook clears that table
// (cleanup_before_exit) right before the Windows installer force-exits us, so Drop stops the API.
pub struct StopApiOnDrop(pub AppHandle);
impl tauri::Resource for StopApiOnDrop {}
impl Drop for StopApiOnDrop {
    fn drop(&mut self) {
        stop_api(&self.0);
        // The matching sidecar too: the Windows updater force-exits without RunEvent::Exit, and a
        // node.exe still running keeps the files the installer replaces locked.
        crate::local_inference::stop(&self.0);
        // Killing Node leaves the ffmpeg or exiftool it started, which lock their files too.
        crate::winjob::end_all();
    }
}

async fn fetch_ok(url: &str) -> bool {
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
    {
        Ok(c) => c,
        Err(_) => return false,
    };
    matches!(client.get(url).send().await, Ok(res) if res.status().as_u16() < 500)
}

pub async fn is_reachable(url: &str) -> bool {
    fetch_ok(url).await
}

#[derive(serde::Deserialize, Default)]
pub struct HealthInfo {
    #[serde(rename = "instanceId")]
    pub instance_id: Option<String>,
}

/// GET /health as the server reports it, or None when it doesn't answer. instance_id is how the
/// app recognises a server at any address (store.rs server_instance_id).
pub async fn health_info(health_url: &str) -> Option<HealthInfo> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .ok()?;
    let res = client.get(health_url).send().await.ok()?;
    if res.status().as_u16() >= 500 {
        return None;
    }
    Some(res.json::<HealthInfo>().await.unwrap_or_default())
}

/// Tells the local API which files the user picked in the shell's dialog (commands.rs
/// pick_import_files), signed with the shell's own secret.
pub async fn report_picked_files(paths: &[String]) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let res = client
        .post(format!(
            "http://127.0.0.1:{LOCAL_PORT}/api/uploads/picked-files"
        ))
        .header("x-lifer-client", "1")
        .header(
            "x-lifer-launch-token",
            crate::local_credential::launch_token(),
        )
        .header(
            "x-lifer-shell-token",
            crate::local_credential::shell_token(),
        )
        .json(&serde_json::json!({ "paths": paths }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if res.status().is_success() {
        Ok(())
    } else {
        Err(format!(
            "The local API refused the picked files ({})",
            res.status()
        ))
    }
}

/// The shell's own call to the local API (`path` under /api), signed like report_picked_files.
pub async fn shell_call(post: bool, path: &str) -> Result<serde_json::Value, String> {
    shell_send(post.then(|| serde_json::json!({})), path).await
}

/// A shell-only POST with a body (the library merge's source).
pub async fn shell_post(path: &str, body: serde_json::Value) -> Result<serde_json::Value, String> {
    shell_send(Some(body), path).await
}

async fn shell_send(
    body: Option<serde_json::Value>,
    path: &str,
) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    let url = format!("http://127.0.0.1:{LOCAL_PORT}/api{path}");
    let req = match body {
        Some(body) => client.post(url).json(&body),
        None => client.get(url),
    };
    let res = req
        .header("x-lifer-client", "1")
        .header(
            "x-lifer-launch-token",
            crate::local_credential::launch_token(),
        )
        .header(
            "x-lifer-shell-token",
            crate::local_credential::shell_token(),
        )
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("{path}: {}", res.status()));
    }
    res.json().await.map_err(|e| e.to_string())
}

// Checks credentials against a remote server's /auth/login natively, avoiding CORS, and returns
// the Set-Cookie values of the session it made, for the window to carry over (commands.rs
// test_login), so the user doesn't sign in a second time once the window is on the server.
pub async fn test_login(url: &str, email: &str, password: &str) -> Result<Vec<String>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;
    let res = client
        .post(format!("{url}/auth/login"))
        // The API's cross-site guard wants this on non-GET requests from Lifer's own clients.
        .header("x-lifer-client", "1")
        .json(&serde_json::json!({ "email": email, "password": password }))
        .send()
        .await
        .map_err(|_| "Couldn't reach that server.".to_string())?;
    if res.status().is_success() {
        return Ok(res
            .headers()
            .get_all(reqwest::header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok().map(str::to_owned))
            .collect());
    }
    #[derive(serde::Deserialize)]
    struct ErrorBody {
        error: Option<String>,
    }
    let message = res
        .json::<ErrorBody>()
        .await
        .ok()
        .and_then(|b| b.error)
        .unwrap_or_else(|| "Invalid email or password".into());
    Err(message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hung_api_is_ended_only_after_its_own_freeze_limit_once_it_has_answered() {
        // 120 s default + 30 s margin, in 15 s checks; the API's 30 s floor; 0 or junk turns it off.
        assert_eq!(misses_allowed(None), Some(10));
        assert_eq!(misses_allowed(Some("")), Some(10));
        assert_eq!(misses_allowed(Some("300")), Some(22));
        assert_eq!(misses_allowed(Some("5")), Some(4));
        assert_eq!(misses_allowed(Some("0")), None);
        assert_eq!(misses_allowed(Some("off")), None);

        let mut l = Liveness {
            limit: 3,
            answered_once: false,
            misses: 0,
        };
        // Still starting: misses don't count.
        assert!(!(0..5).any(|_| l.should_end(false, false)));
        assert!(!l.should_end(true, false));
        assert!(!l.should_end(false, false));
        assert!(!l.should_end(false, false));
        // A sleep starts the count over.
        assert!(!l.should_end(false, true));
        assert!(!l.should_end(false, false));
        assert!(l.should_end(false, false));
        assert!(!l.should_end(true, false));
        assert!(!l.should_end(false, false));
    }

    #[cfg(windows)]
    #[test]
    fn the_install_folder_has_no_windows_long_path_prefix() {
        let dir = PathBuf::from(r"\\?\C:\Users\someone\AppData\Local\Lifer");
        assert_eq!(
            plain_path(&dir),
            PathBuf::from(r"C:\Users\someone\AppData\Local\Lifer")
        );
    }

    #[test]
    #[cfg(unix)]
    fn only_an_orphaned_lifer_api_is_ended() {
        let api = &format!("/Applications/Lifer.app/Contents/MacOS/{} /Applications/Lifer.app/Contents/Resources/api/dist/index.js", crate::NODE_SIDECAR);
        assert!(is_orphaned_api(api, "/sbin/launchd\n", "Lifer"));
        assert!(
            is_orphaned_api(api, "systemd", "lifer-desktop"),
            "a Linux subreaper"
        );
        assert!(
            !is_orphaned_api(api, "/Applications/Lifer.app/Contents/MacOS/Lifer", "Lifer"),
            "a live copy's server"
        );
        assert!(
            !is_orphaned_api("/usr/bin/node server.js", "launchd", "Lifer"),
            "a reused pid"
        );
        assert!(!is_orphaned_api(
            &format!(
                "/x/{} /x/node_modules/data-pipeline/dist/migrate.js",
                crate::NODE_SIDECAR
            ),
            "launchd",
            "Lifer"
        ));
        assert!(!is_orphaned_api(api, "launchd", ""), "own name unknown");
    }

    #[test]
    fn a_library_move_the_shell_missed_is_followed() {
        let root = std::env::temp_dir().join(format!("lifer-api-moved-{}", std::process::id()));
        let (old, new) = (root.join("old"), root.join("new"));
        std::fs::create_dir_all(&old).unwrap();
        std::fs::create_dir_all(&new).unwrap();
        std::fs::write(new.join("photo.jpg"), b"x").unwrap();
        let (old_s, new_s) = (old.to_str().unwrap(), new.to_str().unwrap());

        let copied = serde_json::json!({
            "dataDir": old_s,
            "migration": { "from": old_s, "to": new_s, "copied": true },
        });
        assert_eq!(library_moved_to(old_s, &copied).as_deref(), Some(new_s));
        let uncopied = serde_json::json!({ "migration": { "from": old_s, "to": new_s } });
        assert_eq!(library_moved_to(old_s, &uncopied), None);

        let finished = serde_json::json!({ "dataDir": new_s });
        assert_eq!(library_moved_to(old_s, &finished).as_deref(), Some(new_s));
        assert_eq!(library_moved_to(new_s, &finished), None);
        let renamed_away = root.join("renamed");
        assert_eq!(
            library_moved_to(renamed_away.to_str().unwrap(), &finished).as_deref(),
            Some(new_s)
        );
        let unplugged = root.join("drive").join("Lifer");
        assert_eq!(
            library_moved_to(unplugged.to_str().unwrap(), &finished),
            None
        );
        std::fs::write(old.join("kept.jpg"), b"x").unwrap();
        assert_eq!(
            library_moved_to(old_s, &finished),
            None,
            "a folder that still has photos stays"
        );
        assert_eq!(library_moved_to(old_s, &serde_json::json!({})), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn child_env_drops_the_keys_that_could_open_the_launch_token_gate() {
        let vars = [
            ("LIFER_ALLOW_UNTOKENED_DESKTOP", "1"),
            ("NODE_OPTIONS", "--require /tmp/x.js"),
            ("DATABASE_URL", "postgres://elsewhere/db"),
            ("PATH", "/usr/bin"),
        ]
        .map(|(k, v)| (k.to_string(), v.to_string()));
        let env = child_env(vars.into_iter());
        assert_eq!(env.len(), 1);
        assert_eq!(env.get("PATH").map(String::as_str), Some("/usr/bin"));
    }

    #[test]
    fn database_url_from_the_environment_only_counts_in_debug_builds() {
        let url = Some("postgres://elsewhere/db".to_string());
        assert_eq!(
            dev_database_url(url.clone()).is_some(),
            cfg!(debug_assertions)
        );
        assert_eq!(dev_database_url(None), None);
    }
}
