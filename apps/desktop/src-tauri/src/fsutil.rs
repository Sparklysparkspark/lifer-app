// Crash-safe file writes shared by the config, the offline cache and the database upgrade.
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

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

/// What `clone_tree` copied. `cloned` is true when every file was cloned (copy-on-write), so
/// the copy took no extra disk space.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CloneReport {
    pub files: u64,
    pub bytes: u64,
    pub cloned: bool,
}

/// Copies one file, cloning it when the volume can. True when cloned, false when copied.
#[cfg(target_os = "macos")]
pub fn clone_file(from: &Path, to: &Path) -> std::io::Result<bool> {
    use std::os::unix::ffi::OsStrExt;
    let c =
        |p: &Path| std::ffi::CString::new(p.as_os_str().as_bytes()).map_err(std::io::Error::other);
    const CLONE_NOFOLLOW: u32 = 1; // sys/clonefile.h; libc doesn't export it
    if unsafe { libc::clonefile(c(from)?.as_ptr(), c(to)?.as_ptr(), CLONE_NOFOLLOW) } == 0 {
        return Ok(true);
    }
    fs::copy(from, to).map(|_| false)
}
#[cfg(target_os = "linux")]
pub fn clone_file(from: &Path, to: &Path) -> std::io::Result<bool> {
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
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn clone_file(from: &Path, to: &Path) -> std::io::Result<bool> {
    // CopyFileExW on Windows; reported as not cloned even where a Dev Drive block-clones.
    fs::copy(from, to).map(|_| false)
}

enum Item {
    Dir(PathBuf),
    File(PathBuf, u64),
    Link(PathBuf),
}

// Relative paths under `from`, parents before children, sorted so runs are repeatable.
// A copied postmaster.pid would make the copy's Postgres look already running.
fn walk(from: &Path, rel: &Path, skip: &[&str], out: &mut Vec<Item>) -> std::io::Result<()> {
    let mut entries: Vec<_> = fs::read_dir(from.join(rel))?.collect::<Result<_, _>>()?;
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name();
        let path = rel.join(&name);
        if name == "postmaster.pid" || skip.iter().any(|s| path == Path::new(s)) {
            continue;
        }
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            out.push(Item::Link(path));
        } else if kind.is_dir() {
            out.push(Item::Dir(path.clone()));
            walk(from, &path, skip, out)?;
        } else {
            out.push(Item::File(path, entry.metadata()?.len()));
        }
    }
    Ok(())
}

fn copy_link(from: &Path, to: &Path) -> std::io::Result<()> {
    let target = fs::read_link(from)?;
    #[cfg(unix)]
    return std::os::unix::fs::symlink(target, to);
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileTypeExt;
        if fs::symlink_metadata(from)?.file_type().is_symlink_dir() {
            std::os::windows::fs::symlink_dir(target, to)
        } else {
            std::os::windows::fs::symlink_file(target, to)
        }
    }
}

fn partial_of(to: &Path) -> PathBuf {
    let mut name = to.file_name().unwrap_or_default().to_os_string();
    name.push(".partial");
    to.with_file_name(name)
}

/// Copies the folder `from` to `to` (which must not exist), cloning each file where the volume
/// can. Paths in `skip`, relative to `from`, are left out. Fills `to.partial` and renames it to `to`
/// only when complete, so a half copy is never taken for a whole one; a rerun starts the
/// partial again. `progress(bytes_done, bytes_total)` follows each file. Errors name no paths.
pub fn clone_tree(
    from: &Path,
    to: &Path,
    skip: &[&str],
    progress: impl Fn(u64, u64),
    cancel: &AtomicBool,
) -> Result<CloneReport, String> {
    if to.exists() {
        return Err("the destination folder already exists".into());
    }
    let mut items = Vec::new();
    walk(from, Path::new(""), skip, &mut items)
        .map_err(|e| format!("couldn't read the folder to copy: {e}"))?;
    let total: u64 = items
        .iter()
        .map(|i| if let Item::File(_, len) = i { *len } else { 0 })
        .sum();
    let partial = partial_of(to);
    if partial.exists() {
        remove_tree(&partial)
            .map_err(|e| format!("couldn't clear an earlier unfinished copy: {e}"))?;
    }
    fs::create_dir_all(&partial).map_err(|e| format!("couldn't create the copy's folder: {e}"))?;
    let mut report = CloneReport {
        files: 0,
        bytes: 0,
        cloned: true,
    };
    progress(0, total);
    for item in &items {
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        match item {
            Item::Dir(rel) => fs::create_dir(partial.join(rel))
                .map_err(|e| format!("couldn't create a folder in the copy: {e}"))?,
            Item::Link(rel) => copy_link(&from.join(rel), &partial.join(rel))
                .map_err(|e| format!("couldn't copy a link: {e}"))?,
            Item::File(rel, _) => {
                let cloned = clone_file(&from.join(rel), &partial.join(rel))
                    .map_err(|e| format!("couldn't copy a file: {e}"))?;
                let len = fs::metadata(partial.join(rel))
                    .map(|m| m.len())
                    .unwrap_or(0);
                report.files += 1;
                report.bytes += len;
                report.cloned &= cloned;
                progress(report.bytes, total.max(report.bytes));
            }
        }
    }
    // Folder modes last (deepest first), so a read-only or 0700 folder was still writable while filling.
    for item in items.iter().rev() {
        if let Item::Dir(rel) = item {
            let perms = fs::metadata(from.join(rel))
                .map_err(|e| format!("couldn't read a folder: {e}"))?
                .permissions();
            fs::set_permissions(partial.join(rel), perms)
                .map_err(|e| format!("couldn't set a folder's access: {e}"))?;
        }
    }
    let perms = fs::metadata(from)
        .map_err(|e| format!("couldn't read a folder: {e}"))?
        .permissions();
    fs::set_permissions(&partial, perms)
        .map_err(|e| format!("couldn't set a folder's access: {e}"))?;
    rename_durable(&partial, to).map_err(|e| format!("couldn't finish the copy: {e}"))?;
    Ok(report)
}

/// Space a `clone_tree` of `from` into `to_parent` needs, the free space there (None when it
/// can't be told) and the bytes it copies. Needed is 0 when a test clone of one file succeeds on
/// that volume.
pub fn clone_tree_fits(from: &Path, to_parent: &Path, skip: &[&str]) -> (u64, Option<u64>, u64) {
    let free = crate::pg_upgrade::free_bytes(to_parent);
    let mut items = Vec::new();
    let _ = walk(from, Path::new(""), skip, &mut items);
    let mut needed = 0;
    let mut sample = None;
    for item in &items {
        if let Item::File(rel, len) = item {
            needed += len;
            sample.get_or_insert(rel);
        }
    }
    if let Some(rel) = sample {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let probe = to_parent.join(format!(
            ".clone-test.{}.{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let cloned = clone_file(&from.join(rel), &probe).unwrap_or(false);
        let _ = fs::remove_file(&probe);
        if cloned {
            return (0, free, needed);
        }
    }
    (needed, free, needed)
}

/// `remove_dir_all`, missing counted as removed. On Windows read-only flags are cleared first,
/// since they block deleting a copied file.
pub fn remove_tree(path: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    clear_readonly(path);
    match fs::remove_dir_all(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}
#[cfg(windows)]
#[allow(clippy::permissions_set_readonly_false)]
fn clear_readonly(path: &Path) {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return;
    };
    if meta.file_type().is_symlink() {
        return;
    }
    let mut perms = meta.permissions();
    if perms.readonly() {
        perms.set_readonly(false);
        let _ = fs::set_permissions(path, perms);
    }
    if meta.is_dir() {
        for entry in fs::read_dir(path).into_iter().flatten().flatten() {
            clear_readonly(&entry.path());
        }
    }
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

    fn clone_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lifer-clone-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    // A source tree: nested folders, a 0700 folder, a link, a 0-byte file, and a file of `big` bytes.
    fn clone_source(dir: &Path, big: usize) -> PathBuf {
        let src = dir.join("src");
        fs::create_dir_all(src.join("a/b/c")).unwrap();
        fs::create_dir_all(src.join("postgres-data")).unwrap();
        fs::write(src.join("a/b/c/deep.txt"), b"deep").unwrap();
        fs::write(src.join("empty"), b"").unwrap();
        fs::write(src.join("postgres-data/PG_VERSION"), b"17").unwrap();
        fs::write(src.join("postgres-data/postmaster.pid"), b"123").unwrap();
        fs::write(src.join("api.pid"), b"1").unwrap();
        fs::write(src.join("z-big"), vec![42u8; big]).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(src.join("postgres-data"), fs::Permissions::from_mode(0o700))
                .unwrap();
            fs::set_permissions(
                src.join("a/b/c/deep.txt"),
                fs::Permissions::from_mode(0o600),
            )
            .unwrap();
            std::os::unix::fs::symlink("a/b", src.join("link")).unwrap();
        }
        src
    }

    #[test]
    fn clone_tree_copies_files_modes_and_links_and_skips_pid_files() {
        let dir = clone_dir("tree");
        let src = clone_source(&dir, 200 * 1024 * 1024);
        let to = dir.join("copy");
        let seen = std::cell::Cell::new((0, 0));
        let report = clone_tree(
            &src,
            &to,
            &["api.pid"],
            |d, t| seen.set((d, t)),
            &AtomicBool::new(false),
        )
        .unwrap();
        assert_eq!(report.files, 4);
        assert_eq!(report.bytes, 200 * 1024 * 1024 + 6);
        assert_eq!(seen.get(), (report.bytes, report.bytes));
        assert!(!dir.join("copy.partial").exists());
        assert!(!to.join("api.pid").exists() && !to.join("postgres-data/postmaster.pid").exists());
        // A skip path matches only at its own depth: "b" is not a/b.
        let nested = dir.join("nested");
        clone_tree(
            &src,
            &nested,
            &["b", "a/b/c"],
            |_, _| {},
            &AtomicBool::new(false),
        )
        .unwrap();
        assert!(!nested.join("a/b/c").exists() && nested.join("a/b").is_dir());
        for rel in [
            "a/b/c/deep.txt",
            "empty",
            "postgres-data/PG_VERSION",
            "z-big",
        ] {
            let hash = |root: &Path| crate::embedded_db::sha256_file(&root.join(rel)).unwrap();
            assert_eq!(hash(&src), hash(&to), "{rel}");
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: PathBuf| fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(to.join("postgres-data")), 0o700);
            assert_eq!(mode(to.join("a/b/c/deep.txt")), 0o600);
            assert_eq!(fs::read_link(to.join("link")).unwrap(), Path::new("a/b"));
        }
        #[cfg(target_os = "macos")]
        assert!(report.cloned, "APFS temp folder clones");
        assert!(
            clone_tree(&src, &to, &[], |_, _| {}, &AtomicBool::new(false)).is_err(),
            "never overwrites"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn clone_tree_cancel_leaves_only_the_partial_and_a_rerun_replaces_it() {
        let dir = clone_dir("cancel");
        let src = clone_source(&dir, 1024);
        let to = dir.join("copy");
        let cancel = AtomicBool::new(false);
        let err = clone_tree(
            &src,
            &to,
            &[],
            |d, _| cancel.store(d > 0, Ordering::Relaxed),
            &cancel,
        )
        .unwrap_err();
        assert_eq!(err, "cancelled");
        assert!(!to.exists() && dir.join("copy.partial").exists());
        let report = clone_tree(&src, &to, &[], |_, _| {}, &AtomicBool::new(false)).unwrap();
        assert_eq!(report.files, 5);
        assert!(to.join("z-big").exists() && !dir.join("copy.partial").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn clone_tree_errors_name_no_paths() {
        let dir = clone_dir("missing");
        let src = clone_source(&dir, 10);
        let to = dir.join("copy");
        // The last file vanishes after the listing, as if removed mid-copy.
        let err = clone_tree(
            &src,
            &to,
            &[],
            |d, _| {
                if d > 0 {
                    let _ = fs::remove_file(src.join("z-big"));
                }
            },
            &AtomicBool::new(false),
        )
        .unwrap_err();
        assert!(
            err.starts_with("couldn't copy a file") && !err.contains(&*dir.to_string_lossy()),
            "{err}"
        );
        assert!(!to.exists());
        let err = clone_tree(
            &dir.join("nowhere"),
            &to,
            &[],
            |_, _| {},
            &AtomicBool::new(false),
        )
        .unwrap_err();
        assert!(!err.contains(&*dir.to_string_lossy()), "{err}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn clone_tree_fits_reports_size_or_zero_when_cloning() {
        let dir = clone_dir("fits");
        let src = clone_source(&dir, 4096);
        let (needed, free, bytes) = clone_tree_fits(&src, &dir, &["api.pid"]);
        assert!(free.is_some_and(|f| f > 0));
        // deep.txt, empty, PG_VERSION, z-big; api.pid and postmaster.pid left out.
        assert_eq!(bytes, 4 + 2 + 4096);
        if cfg!(target_os = "macos") {
            assert_eq!(needed, 0);
        } else {
            assert!(needed == 0 || needed >= 4096);
        }
        assert_eq!(
            fs::read_dir(&dir).unwrap().count(),
            1,
            "the probe is removed"
        );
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
