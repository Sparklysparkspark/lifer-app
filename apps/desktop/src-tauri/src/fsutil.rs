// Crash-safe file writes shared by the config, the offline cache and the database upgrade.
use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

/// Writes `contents` to a temp file beside `path`, fsyncs it, renames it over `path`, then
/// fsyncs the folder, so a crash or power loss leaves either the old file or the new one.
/// `mode` (Unix only, e.g. 0o600 for secrets) applies from creation, so the file is never
/// briefly readable by others.
pub fn write_atomic(path: &Path, contents: &[u8], mode: Option<u32>) -> std::io::Result<()> {
    write_via_temp(path, contents, true, mode)
}

/// Replaces `path` through a temp file without fsyncing: readers never see half a file, and
/// losing it to a crash only costs a cache entry.
pub fn write_replace(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    write_via_temp(path, contents, false, None)
}

fn write_via_temp(
    path: &Path,
    contents: &[u8],
    durable: bool,
    mode: Option<u32>,
) -> std::io::Result<()> {
    // Unique per write, so two threads saving the same file never share a temp file.
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let dir = path
        .parent()
        .ok_or_else(|| std::io::Error::other("path has no parent folder"))?;
    fs::create_dir_all(dir)?;
    let tmp = dir.join(format!(
        ".{}.{}.{}.tmp",
        path.file_name().unwrap_or_default().to_string_lossy(),
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        if let Some(mode) = mode {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(mode);
        }
        #[cfg(not(unix))]
        let _ = mode;
        let mut file = options.open(&tmp)?;
        file.write_all(contents)?;
        if durable {
            file.sync_all()?;
        }
        drop(file);
        fs::rename(&tmp, path)?;
        if durable {
            fsync_dir(dir);
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// Renames `from` to `to` and persists the rename in both parent folders.
pub fn rename_durable(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::rename(from, to)?;
    if let Some(dir) = to.parent() {
        fsync_dir(dir);
    }
    if let Some(dir) = from.parent().filter(|d| Some(*d) != to.parent()) {
        fsync_dir(dir);
    }
    Ok(())
}

/// Persists renames and creations inside `dir`. Best effort: a folder can't be fsynced on
/// Windows, and a failure here doesn't undo the rename itself.
pub fn fsync_dir(dir: &Path) {
    #[cfg(unix)]
    if let Ok(handle) = fs::File::open(dir) {
        let _ = handle.sync_all();
    }
    #[cfg(not(unix))]
    let _ = dir;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_atomic_replaces_the_file_and_leaves_no_temp_file() {
        let dir = std::env::temp_dir().join(format!("lifer-fsutil-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let path = dir.join("nested").join("file.json");
        write_atomic(&path, b"one", None).unwrap();
        write_atomic(&path, b"two", None).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"two");
        let entries: Vec<_> = fs::read_dir(path.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(entries, vec![std::ffi::OsString::from("file.json")]);
        let moved = dir.join("moved.json");
        rename_durable(&path, &moved).unwrap();
        assert!(!path.exists() && moved.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn write_atomic_applies_the_mode() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("lifer-fsutil-mode-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let path = dir.join("secret");
        write_atomic(&path, b"s3cret", Some(0o600)).unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        assert_eq!(fs::read(&path).unwrap(), b"s3cret");
        let _ = fs::remove_dir_all(&dir);
    }

    // ---- MOD4-01: how to copy an app data folder with its database (docs/plans/mod-4-implementation.md)
    //   LIFER_CLONE_SPIKE_DIR  a scratch folder on the volume to measure (required)
    //   LIFER_CLONE_SPIKE_GB   the database's size, default 5
    //   LIFER_CLONE_SPIKE_RESOURCES  a folder holding postgres/, default resources-staging; without
    //                                one postgresql_embedded downloads a server
    //   cargo test --lib clone_spike -- --ignored --nocapture

    use postgresql_commands::psql::PsqlBuilder;
    use postgresql_commands::traits::{CommandBuilder, CommandExecutor};
    use std::path::PathBuf;
    use std::time::Instant;

    #[cfg(unix)]
    #[allow(clippy::unnecessary_cast)] // the field types differ per system
    fn free_space(dir: &Path) -> u64 {
        use std::os::unix::ffi::OsStrExt;
        unsafe { libc::sync() };
        let c = std::ffi::CString::new(dir.as_os_str().as_bytes()).unwrap();
        let mut s: libc::statvfs = unsafe { std::mem::zeroed() };
        assert_eq!(unsafe { libc::statvfs(c.as_ptr(), &mut s) }, 0);
        s.f_bavail as u64 * s.f_frsize as u64
    }
    #[cfg(windows)]
    fn free_space(dir: &Path) -> u64 {
        use std::os::windows::ffi::OsStrExt;
        let wide: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
        let mut free = 0u64;
        let ok = unsafe {
            windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        assert_ne!(ok, 0);
        free
    }

    // The candidate per-file clone call. True when the file was cloned, false when copied.
    #[cfg(target_os = "macos")]
    fn clone_file(from: &Path, to: &Path) -> std::io::Result<bool> {
        use std::os::unix::ffi::OsStrExt;
        let c = |p: &Path| std::ffi::CString::new(p.as_os_str().as_bytes()).unwrap();
        let (a, b) = (c(from), c(to));
        const CLONE_NOFOLLOW: u32 = 1; // sys/clonefile.h; libc doesn't export it
        if unsafe { libc::clonefile(a.as_ptr(), b.as_ptr(), CLONE_NOFOLLOW) } == 0 {
            return Ok(true);
        }
        fs::copy(from, to).map(|_| false)
    }
    #[cfg(target_os = "linux")]
    fn clone_file(from: &Path, to: &Path) -> std::io::Result<bool> {
        use std::os::unix::io::AsRawFd;
        let src = fs::File::open(from)?;
        let dst = fs::File::create(to)?;
        if unsafe { libc::ioctl(dst.as_raw_fd(), libc::FICLONE, src.as_raw_fd()) } == 0 {
            dst.set_permissions(src.metadata()?.permissions())?;
            return Ok(true);
        }
        drop(dst);
        fs::copy(from, to).map(|_| false)
    }
    #[cfg(windows)]
    fn clone_file(from: &Path, to: &Path) -> std::io::Result<bool> {
        // CopyFileExW, which block-clones by itself on a ReFS Dev Drive (Windows 11 24H2+).
        fs::copy(from, to).map(|_| false)
    }

    type CopyFn = fn(&Path, &Path) -> std::io::Result<bool>;

    // Walks the tree (no symlinks in a data folder), keeping folder modes. (files, bytes, cloned)
    fn copy_tree_with(from: &Path, to: &Path, skip: &[&str], each: CopyFn) -> (u64, u64, u64) {
        fs::create_dir_all(to).unwrap();
        let mut totals = (0, 0, 0);
        for entry in fs::read_dir(from).unwrap().flatten() {
            if skip.iter().any(|s| entry.file_name() == *s) {
                continue;
            }
            let target = to.join(entry.file_name());
            let meta = entry.metadata().unwrap();
            if meta.is_dir() {
                let (f, b, c) = copy_tree_with(&entry.path(), &target, skip, each);
                totals = (totals.0 + f, totals.1 + b, totals.2 + c);
            } else {
                let cloned = each(&entry.path(), &target).unwrap();
                totals = (
                    totals.0 + 1,
                    totals.1 + meta.len(),
                    totals.2 + cloned as u64,
                );
            }
        }
        fs::set_permissions(to, fs::metadata(from).unwrap().permissions()).unwrap();
        totals
    }

    fn psql(postgresql: &postgresql_embedded::PostgreSQL, sql: &str) -> String {
        let (stdout, _) = PsqlBuilder::from(postgresql.settings())
            .dbname("lifer")
            .no_psqlrc()
            .command(sql)
            .tuples_only()
            .no_align()
            .variable(("ON_ERROR_STOP", "1"))
            .build()
            .execute()
            .unwrap_or_else(|e| panic!("{sql}: {e}"));
        stdout.trim().to_string()
    }

    fn pg_control(app: &Path) -> String {
        crate::embedded_db::sha256_file(&app.join("app-data/postgres-data/global/pg_control"))
            .unwrap()
    }

    #[test]
    #[ignore = "MOD4-01 spike: set LIFER_CLONE_SPIKE_DIR, takes minutes and gigabytes"]
    fn clone_spike() {
        use crate::embedded_db::start_embedded_postgres;
        let work = PathBuf::from(
            std::env::var_os("LIFER_CLONE_SPIKE_DIR").expect("set LIFER_CLONE_SPIKE_DIR"),
        );
        let gb: f64 = std::env::var("LIFER_CLONE_SPIKE_GB")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(5.0);
        let resources = std::env::var_os("LIFER_CLONE_SPIKE_RESOURCES")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources-staging"));
        let source = work.join("Lifer");
        let _ = fs::remove_dir_all(&work);
        fs::create_dir_all(&work).unwrap();
        let say = |line: String| eprintln!("[clone_spike] {line}");
        say(format!("{} on {}", std::env::consts::OS, work.display()));

        // A Lifer app data folder: a cluster of about `gb` GB plus a few derived files and the key.
        let started = Instant::now();
        tauri::async_runtime::block_on(async {
            let (pg, _) = start_embedded_postgres(&source, &resources)
                .await
                .expect("first start");
            // PLAIN storage: no TOAST compression, so the size on disk is the size asked for.
            let rows = (gb * 524_288.0) as u64;
            psql(&pg, "CREATE TABLE spike_filler (b text); ALTER TABLE spike_filler ALTER b SET STORAGE PLAIN");
            for chunk in (0..rows).step_by(500_000) {
                let end = (chunk + 500_000).min(rows);
                psql(&pg, &format!("INSERT INTO spike_filler SELECT repeat(md5(g::text), 60) FROM generate_series({}, {end}) g", chunk + 1));
            }
            psql(&pg, "CHECKPOINT");
            pg.stop().await.expect("stop");
        });
        for kind in ["thumb", "display"] {
            fs::create_dir_all(source.join("app-data").join(kind)).unwrap();
            for i in 0..200 {
                fs::write(
                    source.join("app-data").join(kind).join(format!("{i}.webp")),
                    vec![7u8; 40_000],
                )
                .unwrap();
            }
        }
        fs::write(source.join("app-data/secrets"), b"at-rest key").unwrap();
        say(format!(
            "built the source in {:.0}s",
            started.elapsed().as_secs_f64()
        ));

        // 3. pg_control changes on every start and on every clean stop.
        let at_rest = pg_control(&source);
        let (running, stopped) = tauri::async_runtime::block_on(async {
            let (pg, _) = start_embedded_postgres(&source, &resources).await.unwrap();
            let running = pg_control(&source);
            pg.stop().await.unwrap();
            (running, pg_control(&source))
        });
        say(format!(
            "pg_control changed on start: {}, on clean stop: {}, a second read at rest is stable: {}",
            running != at_rest,
            stopped != running,
            pg_control(&source) == stopped
        ));
        assert!(running != at_rest && stopped != running);

        // 1. Each copy method: time and extra disk used. The plain copy is std::fs::copy.
        let methods: [(&str, CopyFn); 2] = [
            ("clone_file", clone_file),
            ("std::fs::copy", |a, b| fs::copy(a, b).map(|_| false)),
        ];
        for (i, (name, each)) in methods.into_iter().enumerate() {
            let target = work.join(format!("Beaver{i}"));
            let free_before = free_space(&work);
            let started = Instant::now();
            let (files, bytes, cloned) =
                copy_tree_with(&source, &target, &["postmaster.pid"], each);
            let secs = started.elapsed().as_secs_f64();
            let used = free_before.saturating_sub(free_space(&work));
            say(format!(
                "{name}: {files} files, {:.2} GB in {secs:.1}s, {cloned} cloned, extra disk {:.2} GB",
                bytes as f64 / 1e9,
                used as f64 / 1e9
            ));

            // 2. The copy starts elsewhere: the 0700 mode survives, a stale postmaster.pid from a
            // dead process is cleared, and the data is all there.
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = fs::metadata(target.join("app-data/postgres-data"))
                    .unwrap()
                    .permissions()
                    .mode();
                assert_eq!(mode & 0o777, 0o700);
            }
            let mut dead = std::process::Command::new(if cfg!(windows) { "cmd" } else { "true" })
                .args(if cfg!(windows) {
                    &["/C", "exit"][..]
                } else {
                    &[][..]
                })
                .spawn()
                .unwrap();
            dead.wait().unwrap();
            let pid_file = target.join("app-data/postgres-data/postmaster.pid");
            fs::write(&pid_file, format!("{}\n{}\n", dead.id(), target.display())).unwrap();
            assert!(target
                .join("app-data/postgres-data/postmaster.opts")
                .exists());
            tauri::async_runtime::block_on(async {
                let (pg, _) = start_embedded_postgres(&target, &resources)
                    .await
                    .expect("the copy starts");
                assert_eq!(
                    psql(&pg, "SELECT count(*) FROM spike_filler"),
                    ((gb * 524_288.0) as u64).to_string()
                );
                pg.stop().await.unwrap();
            });
            say(format!("{name}: the copy started on its own folder with a stale postmaster.pid and the old postmaster.opts"));
            fs::remove_dir_all(&target).unwrap();
        }
        if std::env::var_os("LIFER_CLONE_SPIKE_KEEP").is_none() {
            let _ = fs::remove_dir_all(&work);
        }
    }
}
