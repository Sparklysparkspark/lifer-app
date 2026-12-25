// Runs an embedded Postgres server as a managed sidecar so local mode needs no manual setup.
// Plain Postgres, no PostGIS: the schema never calls a PostGIS function, and geometry lives in TS.
// The server is bundled with the app (scripts/stage-postgres.js), so nothing is downloaded.
// A data folder made by an older PostgreSQL major is upgraded first (pg_upgrade.rs).
use crate::pg_upgrade;
use crate::APP_NAME;
use postgresql_commands::pg_ctl::{Mode, PgCtlBuilder};
use postgresql_commands::psql::PsqlBuilder;
use postgresql_commands::traits::{AsyncCommandExecutor, CommandBuilder};
use postgresql_embedded::{PostgreSQL, Settings};
use std::path::{Path, PathBuf};
use std::time::Duration;

const DB_NAME: &str = "lifer";
const DB_USER: &str = "postgres";
// Every install before per-install passwords used this one. Only used to migrate those clusters.
const LEGACY_DB_PASSWORD: &str = "lifer-embedded";
// Per-install random password, 0600, next to postgres-data (never inside it: initdb needs that
// dir empty). scripts/headless-postgres.js reads the same file.
const PASSWORD_FILE: &str = "postgres-password";

/// Builds this instance's own connection URL from its resolved settings (host/port are only
/// known for certain after start() resolves a dynamic port=0 to a real one).
pub fn connection_url(postgresql: &PostgreSQL) -> String {
    let s = postgresql.settings();
    format!(
        "postgres://{}:{}@{}:{}/{}",
        s.username, s.password, s.host, s.port, DB_NAME
    )
}

// Absolute on macOS, so a same-named program earlier in PATH can't stand in. Linux distros differ.
pub(crate) const PS: &str = if cfg!(target_os = "macos") {
    "/bin/ps"
} else {
    "ps"
};
pub(crate) const KILL: &str = if cfg!(target_os = "macos") {
    "/bin/kill"
} else {
    "kill"
};

/// pg_ctl and the data dir, for the API sidecar's watchdog to stop Postgres if this app dies.
pub fn pg_ctl_and_data_dir(postgresql: &PostgreSQL) -> (PathBuf, PathBuf) {
    let settings = postgresql.settings();
    let exe = if cfg!(windows) {
        "pg_ctl.exe"
    } else {
        "pg_ctl"
    };
    (settings.binary_dir().join(exe), settings.data_dir.clone())
}

// A crash or force-quit leaves postmaster.pid behind, and pg_ctl then refuses to start. Only
// remove it when its pid is dead or now belongs to another program; a live postgres is a real
// conflict and is left alone.
#[cfg(unix)]
pub(crate) fn clear_stale_lock_if_dead(data_dir: &Path) {
    let pid_file = data_dir.join("postmaster.pid");
    let Ok(contents) = std::fs::read_to_string(&pid_file) else {
        return;
    };
    let Some(pid) = contents
        .lines()
        .next()
        .and_then(|l| l.trim().parse::<i32>().ok())
    else {
        return;
    };
    let alive = std::process::Command::new(KILL)
        .args(["-0", &pid.to_string()])
        .status()
        .map(|s| s.success())
        .unwrap_or(true); // can't tell, so assume alive and leave the lock
                          // Postgres itself only ignores a reused pid when another user owns it.
    if !alive || !lock_pid_is_postgres(data_dir) {
        let _ = std::fs::remove_file(&pid_file);
    }
}
#[cfg(not(unix))]
pub(crate) fn clear_stale_lock_if_dead(_data_dir: &Path) {}

// Unix pid-reuse guard: only treat the lock's pid as ours if it's actually a postgres process.
#[cfg(unix)]
fn lock_pid_is_postgres(data_dir: &Path) -> bool {
    let Ok(contents) = std::fs::read_to_string(data_dir.join("postmaster.pid")) else {
        return false;
    };
    let Some(pid) = contents.lines().next().map(str::trim) else {
        return false;
    };
    std::process::Command::new(PS)
        .args(["-p", pid, "-o", "comm="])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).contains("postgres"))
        // ps couldn't run: can't tell, so treat it as postgres and keep the lock.
        .unwrap_or(true)
}
#[cfg(not(unix))]
fn lock_pid_is_postgres(_data_dir: &Path) -> bool {
    // pg_ctl on Windows signals through a per-data-dir named event, not the pid, so a reused
    // pid can't be hit by the stop below.
    true
}

// A force-quit skips stop_api() and can leave the previous postmaster running on this data dir.
// If pg_ctl status confirms it, stop it (fast mode) so this launch can start its own.
async fn stop_orphaned_postgres(postgresql: &PostgreSQL) {
    let data_dir = postgresql.settings().data_dir.clone();
    if !data_dir.join("postmaster.pid").exists() || !lock_pid_is_postgres(&data_dir) {
        return;
    }
    let running = PgCtlBuilder::from(postgresql.settings())
        .mode(Mode::Status)
        .pgdata(&data_dir)
        .build_tokio()
        .execute(Some(Duration::from_secs(10)))
        .await
        .is_ok();
    if !running {
        return;
    }
    eprintln!("[embedded_db] stopping a postgres left running by a previous launch");
    match tokio::time::timeout(Duration::from_secs(30), postgresql.stop()).await {
        Ok(Ok(())) => {}
        Ok(Err(e)) => eprintln!("[embedded_db] couldn't stop the orphaned postgres: {e}"),
        Err(_) => eprintln!("[embedded_db] orphaned postgres didn't stop within 30s"),
    }
}

fn password_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("app-data").join(PASSWORD_FILE)
}

fn read_password(path: &Path) -> Option<String> {
    let value = std::fs::read_to_string(path).ok()?;
    let value = value.trim();
    (!value.is_empty()).then(|| value.to_string())
}

// Hex keeps it safe to embed in a connection URL and a SQL literal without escaping.
fn generate_password() -> Result<String, String> {
    crate::local_inference::random_token()
        .map_err(|e| format!("Couldn't generate a database password: {e}"))
}

pub(crate) fn write_secret_file(path: &Path, contents: &str) -> Result<(), String> {
    crate::fsutil::write_atomic(path, contents.as_bytes(), Some(0o600))
        .map_err(|e| format!("Couldn't save {}: {e}", path.display()))
}

/// The PostgreSQL install bundled in the app's resources (resources/postgres, staged by
/// scripts/stage-postgres.js), if this build has one. A local macOS build made without
/// LIFER_POSTGRES_DIR, or `tauri dev` before prepare-resources, has none.
pub(crate) fn bundled_installation(resources: &Path) -> Option<PathBuf> {
    let dir = resources.join("postgres");
    let pg_ctl = if cfg!(windows) {
        "pg_ctl.exe"
    } else {
        "pg_ctl"
    };
    dir.join("bin").join(pg_ctl).is_file().then_some(dir)
}

fn settings_for(data_dir: &Path, password: &str, installation: Option<&Path>) -> Settings {
    let mut settings = Settings {
        data_dir: data_dir.to_path_buf(),
        username: DB_USER.to_string(),
        password: password.to_string(),
        // Persist across launches. A temporary instance deletes its data dir on stop().
        temporary: false,
        // A free loopback port. Left at 0, postgresql_embedded probes one on 0.0.0.0, and a listen
        // on every network makes Windows Firewall ask the user about Lifer on first setup.
        port: pg_upgrade::free_port().unwrap_or(0),
        // The crate gives initdb and pg_ctl 5 seconds each; a first launch on a slow Windows disk,
        // with Defender scanning every new file, takes far longer.
        timeout: Some(Duration::from_secs(180)),
        ..Settings::default()
    };
    // Run the bundled server in place: setup() then skips its download entirely and only runs
    // initdb on a fresh data dir. Without one, the crate downloads the latest theseus-rs build
    // into ~/.theseus/postgresql, as every build did before the server was bundled.
    if let Some(dir) = installation {
        settings.installation_dir = dir.to_path_buf();
        settings.trust_installation_dir = true;
    }
    settings
}

// A previous instance can still be mid-shutdown when this one starts; retry briefly, re-checking
// for a now-dead stale lock each time. A real, persistent conflict still fails every attempt.
async fn start_with_retries(postgresql: &mut PostgreSQL) -> Result<(), String> {
    const START_RETRIES: u32 = 5;
    let mut last_err = String::new();
    for attempt in 0..START_RETRIES {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(750)).await;
            clear_stale_lock_if_dead(&postgresql.settings().data_dir);
        }
        match postgresql.start().await {
            Ok(()) => return Ok(()),
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(format!(
        "Couldn't start the embedded database after {START_RETRIES} attempts: {last_err}"
    ))
}

// Runs one statement from a 0600 temp file, so the new password never shows up in `ps`.
async fn run_sql_as(
    postgresql: &PostgreSQL,
    password: &str,
    sql: &str,
    scratch_dir: &Path,
) -> Result<(), String> {
    let sql_path = scratch_dir.join(format!("rotate-password-{}.sql", std::process::id()));
    write_secret_file(&sql_path, sql)?;
    let result = PsqlBuilder::from(postgresql.settings())
        .dbname("postgres")
        .no_psqlrc()
        .pg_password(password)
        .file(&sql_path)
        .variable(("ON_ERROR_STOP", "1"))
        .quiet()
        .build_tokio()
        .execute(Some(Duration::from_secs(30)))
        .await
        .map(|_| ())
        .map_err(|e| e.to_string());
    let _ = std::fs::remove_file(&sql_path);
    result
}

// Moves a cluster created with LEGACY_DB_PASSWORD onto `new_password`. The new password sits in
// a .pending file until ALTER USER succeeds, so a crash in between is recoverable next launch.
async fn rotate_legacy_password(
    data_dir: &Path,
    installation: Option<&Path>,
    new_password: &str,
    password_file: &Path,
) -> Result<(), String> {
    let scratch_dir = password_file.parent().unwrap_or(data_dir);
    let mut postgresql = PostgreSQL::new(settings_for(data_dir, LEGACY_DB_PASSWORD, installation));
    postgresql
        .setup()
        .await
        .map_err(|e| format!("Couldn't set up the embedded database: {e}"))?;
    stop_orphaned_postgres(&postgresql).await;
    start_with_retries(&mut postgresql).await?;

    let alter = format!("ALTER USER {DB_USER} PASSWORD '{new_password}';");
    let result = match run_sql_as(&postgresql, LEGACY_DB_PASSWORD, &alter, scratch_dir).await {
        Ok(()) => Ok(()),
        // An earlier launch may have applied the pending password but crashed before saving it.
        Err(legacy_err) => run_sql_as(&postgresql, new_password, "SELECT 1;", scratch_dir)
            .await
            .map_err(|_| locked_out_message(password_file, &legacy_err)),
    };

    if tokio::time::timeout(Duration::from_secs(30), postgresql.stop())
        .await
        .is_err()
    {
        eprintln!("[embedded_db] postgres didn't stop within 30s after the password update");
    }
    result
}

// Neither the shared password nor a pending one opens the cluster: its own password file is gone.
fn locked_out_message(password_file: &Path, detail: &str) -> String {
    format!(
        "{APP_NAME} couldn't open your library's database because its password file is missing or out of date:\n{}\n\nIf you have a backup of this computer, restore that file to the same place and open {APP_NAME} again. Your library's data is still there.\n\n({detail})",
        password_file.display()
    )
}

// Every password an existing cluster may have, most likely first: this install's, one a crash
// left pending mid-rotation, and the legacy shared one. For pg_upgrade, which runs before
// resolve_password() can start the (old) server.
pub(crate) fn password_candidates(app_data_dir: &Path) -> Vec<String> {
    let path = password_path(app_data_dir);
    [
        read_password(&path),
        read_password(&path.with_extension("pending")),
    ]
    .into_iter()
    .flatten()
    .chain(std::iter::once(LEGACY_DB_PASSWORD.to_string()))
    .collect()
}

// The password this install's cluster uses, creating or migrating it on first run.
async fn resolve_password(
    app_data_dir: &Path,
    data_dir: &Path,
    installation: Option<&Path>,
) -> Result<String, String> {
    let path = password_path(app_data_dir);
    if let Some(password) = read_password(&path) {
        return Ok(password);
    }
    if !data_dir.join("PG_VERSION").exists() {
        // Fresh cluster: initdb will use this password directly.
        let password = generate_password()?;
        write_secret_file(&path, &password)?;
        return Ok(password);
    }
    let pending = path.with_extension("pending");
    let password = match read_password(&pending) {
        Some(p) => p,
        None => {
            let p = generate_password()?;
            write_secret_file(&pending, &p)?;
            p
        }
    };
    eprintln!(
        "[embedded_db] replacing the shared default database password with a per-install one"
    );
    rotate_legacy_password(data_dir, installation, &password, &path).await?;
    std::fs::rename(&pending, &path)
        .map_err(|e| format!("Couldn't save {}: {e}", path.display()))?;
    Ok(password)
}

/// Sets up (first run only) and starts embedded Postgres, creating the `lifer` database if needed.
/// Runs the server bundled in `resources` when there is one. Returns the instance (dropping it
/// shuts the server down) and its connection URL.
pub async fn start_embedded_postgres(
    app_data_dir: &Path,
    resources: &Path,
) -> Result<(PostgreSQL, String), String> {
    let data_dir = app_data_dir.join("app-data").join("postgres-data");
    let installation = bundled_installation(resources);
    match &installation {
        Some(dir) => eprintln!(
            "[embedded_db] using the bundled PostgreSQL in {}",
            dir.display()
        ),
        None => eprintln!(
            "[embedded_db] this build has no bundled PostgreSQL, so it uses a downloaded one"
        ),
    }
    // A data folder from an older PostgreSQL major (or an upgrade a crash interrupted) is dealt
    // with before anything else starts a server on it.
    pg_upgrade::prepare(
        app_data_dir,
        resources,
        installation.as_deref(),
        password_candidates(app_data_dir),
    )
    .await?;
    clear_stale_lock_if_dead(&data_dir);
    let password = resolve_password(app_data_dir, &data_dir, installation.as_deref()).await?;

    let mut postgresql =
        PostgreSQL::new(settings_for(&data_dir, &password, installation.as_deref()));
    postgresql
        .setup()
        .await
        .map_err(|e| format!("Couldn't set up the embedded database: {e}"))?;
    // After setup(), since pg_ctl's binary path is only known once setup has resolved it.
    stop_orphaned_postgres(&postgresql).await;

    start_with_retries(&mut postgresql).await?;

    let db_exists = postgresql
        .database_exists(DB_NAME)
        .await
        .map_err(|e| format!("Couldn't check for the lifer database: {e}"))?;
    if !db_exists {
        postgresql
            .create_database(DB_NAME)
            .await
            .map_err(|e| format!("Couldn't create the lifer database: {e}"))?;
    }

    // Just upgraded: confirmed (and the old copy offered for deletion) once the API answers.
    pg_upgrade::after_start(app_data_dir);

    let database_url = connection_url(&postgresql);
    Ok((postgresql, database_url))
}

pub(crate) fn sha256_file(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let read_err = |e: std::io::Error| format!("Couldn't read {}: {e}", path.display());
    let mut file = std::fs::File::open(path).map_err(read_err)?;
    let mut hasher = Sha256::new();
    // sha2 0.11 hashers no longer implement io::Write, so the file is fed in chunks.
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = file.read(&mut buf).map_err(read_err)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn a_lock_held_by_a_live_program_that_is_not_postgres_is_cleared() {
        let dir = std::env::temp_dir().join(format!("lifer-stale-lock-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // This test process is alive and is not postgres, like a pid reused after a crash.
        std::fs::write(
            dir.join("postmaster.pid"),
            format!("{}\n", std::process::id()),
        )
        .unwrap();
        clear_stale_lock_if_dead(&dir);
        assert!(!dir.join("postmaster.pid").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sha256_file_matches_the_standard_digest_across_chunks() {
        use sha2::{Digest, Sha256};
        let dir = std::env::temp_dir().join(format!("lifer-sha256-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let small = dir.join("abc");
        std::fs::write(&small, b"abc").unwrap();
        assert_eq!(
            sha256_file(&small).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        // Larger than the read buffer, so several chunks are hashed.
        let large = dir.join("large");
        let bytes: Vec<u8> = (0..(5 << 20) + 7).map(|i| (i % 251) as u8).collect();
        std::fs::write(&large, &bytes).unwrap();
        let expected: String = Sha256::digest(&bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(sha256_file(&large).unwrap(), expected);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    // Starts the bundled server the way the app does (setup, initdb on first launch, start,
    // create the lifer database), twice on one data dir. Needs the staged server, so run it after
    // `npm run prepare-resources` (with LIFER_POSTGRES_DIR on macOS):
    //   cargo test --lib bundled_postgres -- --ignored
    #[test]
    #[ignore = "needs resources-staging/postgres from npm run prepare-resources"]
    fn bundled_postgres_starts_and_reopens() {
        // Canonicalized as Tauri does for resource_dir (on Windows that adds \\?\), then cleaned as
        // api::resources_root does: the path a real install starts the server from.
        let staged = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources-staging");
        let resources = crate::api::plain_path(&std::fs::canonicalize(staged).unwrap());
        let installation =
            bundled_installation(&resources).expect("no staged PostgreSQL in resources-staging");
        // Non-ASCII, like a Windows profile folder named José.
        let root = std::env::temp_dir().join(format!("lifer-tëst-ü-{}", std::process::id()));
        let app_data_dir = root.join("José");
        let _ = std::fs::remove_dir_all(&root);

        tauri::async_runtime::block_on(async {
            let (first, url) = start_embedded_postgres(&app_data_dir, &resources)
                .await
                .expect("first launch");
            assert_eq!(first.settings().installation_dir, installation);
            assert!(first.database_exists(DB_NAME).await.unwrap());
            first.stop().await.expect("stop");

            // Second launch: same data dir, same per-install password, nothing to set up.
            let (second, second_url) = start_embedded_postgres(&app_data_dir, &resources)
                .await
                .expect("second launch");
            let without_port = |u: &str| u.rsplit_once(':').map(|(a, _)| a.to_string());
            assert_eq!(without_port(&url), without_port(&second_url));
            assert!(second.database_exists(DB_NAME).await.unwrap());
            second.stop().await.expect("stop");
        });
        let _ = std::fs::remove_dir_all(&root);
    }
}
