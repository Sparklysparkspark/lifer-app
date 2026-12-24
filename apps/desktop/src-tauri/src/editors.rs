// "Open in" for photo editors: finds the ones installed in their usual places and opens files in a
// chosen one. Only the app's own pages may ask; the page names an editor id from this list, never
// a program path, and every file must exist.
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::{AppHandle, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::security::is_app_page;

/// The system's own handler for the file type, offered beside the editors found.
const SYSTEM: &str = "system";
/// An app the user picked in the system's own file picker, kept on this computer only.
const OTHER: &str = "other";
const OTHER_FILE: &str = "other-editor.txt";
const MAX_FILES: usize = 200;
// Keeps a scan of a big Applications or Program Files folder to a moment.
const MAX_DEPTH: usize = 3;
const MAX_ENTRIES: usize = 3000;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Os {
    Mac,
    Windows,
    Linux,
}

fn current_os() -> Os {
    if cfg!(target_os = "macos") {
        Os::Mac
    } else if cfg!(windows) {
        Os::Windows
    } else {
        Os::Linux
    }
}

struct Editor {
    id: &'static str,
    name: &'static str,
    /// macOS: start of the .app name.
    mac: &'static str,
    /// Windows: a folder name the program sits under, and the start of its .exe name; empty when
    /// there is no Windows version.
    win_dir: &'static str,
    win_exe: &'static str,
    /// Linux: commands on PATH, Flatpak's exported app ids included.
    bins: &'static [&'static str],
}

/// In the order Lifer suggests them: raw developers before pixel editors, so the first one found
/// is the default rather than whatever the system opens photos with.
const EDITORS: [Editor; 12] = [
    Editor {
        id: "lightroom-classic",
        name: "Lightroom Classic",
        mac: "Adobe Lightroom Classic",
        win_dir: "lightroom classic",
        win_exe: "lightroom",
        bins: &[],
    },
    // The cloud app's bundle is exactly this name; a prefix alone would also match Classic.
    Editor {
        id: "lightroom",
        name: "Lightroom",
        mac: "Adobe Lightroom.app",
        win_dir: "adobe lightroom cc",
        win_exe: "lightroom",
        bins: &[],
    },
    Editor {
        id: "darktable",
        name: "darktable",
        mac: "darktable",
        win_dir: "darktable",
        win_exe: "darktable",
        bins: &["darktable", "org.darktable.Darktable"],
    },
    Editor {
        id: "dxo",
        name: "DxO PhotoLab",
        mac: "DxO PhotoLab",
        win_dir: "dxo",
        win_exe: "dxo.photolab",
        bins: &[],
    },
    Editor {
        id: "aftershoot",
        name: "Aftershoot",
        mac: "Aftershoot",
        win_dir: "aftershoot",
        win_exe: "aftershoot",
        bins: &["aftershoot"],
    },
    Editor {
        id: "capture-one",
        name: "Capture One",
        mac: "Capture One",
        win_dir: "capture one",
        win_exe: "captureone",
        bins: &[],
    },
    Editor {
        id: "affinity",
        name: "Affinity Photo",
        mac: "Affinity",
        win_dir: "affinity",
        win_exe: "photo",
        bins: &[],
    },
    Editor {
        id: "photoshop",
        name: "Photoshop",
        mac: "Adobe Photoshop",
        win_dir: "adobe photoshop",
        win_exe: "photoshop",
        bins: &[],
    },
    Editor {
        id: "pixelmator-pro",
        name: "Pixelmator Pro",
        mac: "Pixelmator Pro",
        win_dir: "",
        win_exe: "",
        bins: &[],
    },
    Editor {
        id: "gimp",
        name: "GIMP",
        mac: "GIMP",
        win_dir: "gimp",
        win_exe: "gimp-",
        bins: &["gimp", "org.gimp.GIMP"],
    },
    Editor {
        id: "photomator",
        name: "Photomator",
        mac: "Photomator",
        win_dir: "",
        win_exe: "",
        bins: &[],
    },
    Editor {
        id: "rawtherapee",
        name: "RawTherapee",
        mac: "RawTherapee",
        win_dir: "rawtherapee",
        win_exe: "rawtherapee",
        bins: &["rawtherapee", "com.rawtherapee.RawTherapee"],
    },
];

#[derive(Serialize, Debug, PartialEq)]
pub struct EditorInfo {
    id: String,
    name: String,
}

/// Where each system keeps programs: application folders, and PATH folders on Linux.
struct Roots {
    apps: Vec<PathBuf>,
    path: Vec<PathBuf>,
}

fn system_roots(os: Os) -> Roots {
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    let mut apps = Vec::new();
    match os {
        Os::Mac => {
            apps.push(PathBuf::from("/Applications"));
            if let Some(h) = env("HOME") {
                apps.push(h.join("Applications"));
            }
        }
        Os::Windows => {
            for k in ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"] {
                apps.extend(env(k));
            }
            if let Some(l) = env("LOCALAPPDATA") {
                apps.push(l.join("Programs"));
            }
        }
        Os::Linux => {}
    }
    let mut path: Vec<PathBuf> =
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect();
    path.extend(
        [
            "/usr/bin",
            "/usr/local/bin",
            "/snap/bin",
            "/var/lib/flatpak/exports/bin",
        ]
        .map(PathBuf::from),
    );
    // Per-user Flatpak installs.
    path.extend(env("HOME").map(|h| h.join(".local/share/flatpak/exports/bin")));
    Roots { apps, path }
}

/// The first entry within a few levels of `dir` that `pred` accepts. `.app` bundles are not entered.
fn find(
    dir: &Path,
    depth: usize,
    seen: &mut usize,
    pred: &dyn Fn(&Path) -> bool,
) -> Option<PathBuf> {
    let mut entries: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .collect();
    entries.sort();
    for p in &entries {
        *seen += 1;
        if *seen > MAX_ENTRIES {
            return None;
        }
        if pred(p) {
            return Some(p.clone());
        }
    }
    if depth > 1 {
        for p in entries
            .iter()
            .filter(|p| p.is_dir() && p.extension().is_none_or(|e| e != "app"))
        {
            if let Some(hit) = find(p, depth - 1, seen, pred) {
                return Some(hit);
            }
        }
    }
    None
}

fn lower(p: &Path) -> String {
    p.file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

fn locate(e: &Editor, os: Os, roots: &Roots) -> Option<PathBuf> {
    match os {
        Os::Mac => {
            let prefix = e.mac.to_lowercase();
            let pred = |p: &Path| {
                p.is_dir()
                    && p.extension().is_some_and(|x| x == "app")
                    && lower(p).starts_with(&prefix)
            };
            roots
                .apps
                .iter()
                .find_map(|r| find(r, MAX_DEPTH, &mut 0, &pred))
        }
        Os::Windows => {
            if e.win_exe.is_empty() {
                return None;
            }
            let pred = |p: &Path| {
                p.extension().is_some_and(|x| x.eq_ignore_ascii_case("exe"))
                    && lower(p).starts_with(e.win_exe)
                    && p.to_string_lossy().to_lowercase().contains(e.win_dir)
            };
            roots
                .apps
                .iter()
                .find_map(|r| find(r, MAX_DEPTH + 1, &mut 0, &pred))
        }
        Os::Linux => e
            .bins
            .iter()
            .flat_map(|b| roots.path.iter().map(move |d| d.join(b)))
            .find(|p| p.is_file()),
    }
}

/// The editors found, plus the system default when at least one was. Nothing found means the
/// page shows no "Open in" at all.
fn detect(os: Os, roots: &Roots) -> Vec<EditorInfo> {
    let mut found: Vec<EditorInfo> = EDITORS
        .iter()
        .filter(|e| locate(e, os, roots).is_some())
        .map(|e| EditorInfo {
            id: e.id.into(),
            name: e.name.into(),
        })
        .collect();
    if !found.is_empty() {
        found.push(EditorInfo {
            id: SYSTEM.into(),
            name: "System default".into(),
        });
    }
    found
}

/// The app picked with Other..., while it is still there.
fn other_editor(app: &AppHandle) -> Option<PathBuf> {
    let saved = std::fs::read_to_string(crate::app_data_dir(app).join(OTHER_FILE)).ok()?;
    let program = PathBuf::from(saved.trim());
    program.exists().then_some(program)
}

fn other_info(program: &Path) -> EditorInfo {
    EditorInfo {
        id: OTHER.into(),
        name: program
            .file_stem()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Other app".into()),
    }
}

#[tauri::command]
pub fn editors_list(app: AppHandle, window: WebviewWindow) -> Vec<EditorInfo> {
    if !is_app_page(&window) {
        return Vec::new();
    }
    let os = current_os();
    let mut found = detect(os, &system_roots(os));
    if let Some(program) = other_editor(&app) {
        let at = found.len().saturating_sub(usize::from(!found.is_empty()));
        found.insert(at, other_info(&program));
        if found.len() == 1 {
            found.push(EditorInfo {
                id: SYSTEM.into(),
                name: "System default".into(),
            });
        }
    }
    found
}

/// Other...: the system's file picker chooses the app, so a page never names a program to run.
/// None when the picker was cancelled.
#[tauri::command]
pub async fn editor_pick_other(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Option<EditorInfo>, String> {
    if !is_app_page(&window) {
        return Err("Not allowed".into());
    }
    let dialog = app.dialog().file().set_title("Choose a photo editor");
    let dialog = match current_os() {
        Os::Mac => dialog
            .set_directory("/Applications")
            .add_filter("Applications", &["app"]),
        Os::Windows => dialog.add_filter("Programs", &["exe"]),
        Os::Linux => dialog,
    };
    let picked = tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_file())
        .await
        .ok()
        .flatten();
    let Some(picked) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    std::fs::write(
        crate::app_data_dir(&app).join(OTHER_FILE),
        picked.to_string_lossy().as_bytes(),
    )
    .map_err(|e| e.to_string())?;
    Ok(Some(other_info(&picked)))
}

// Windows caps a command line at 32,767 characters; the rest is room for the program's path.
const WIN_ARGS_LIMIT: usize = 30_000;

/// The files in runs whose quoted, spaced paths fit in `limit` characters (at least one file each).
fn batches(files: &[PathBuf], limit: usize) -> Vec<&[PathBuf]> {
    let mut out = Vec::new();
    let (mut start, mut len) = (0, 0);
    for (i, f) in files.iter().enumerate() {
        let n = f.as_os_str().len() + 3;
        if i > start && len + n > limit {
            out.push(&files[start..i]);
            start = i;
            len = 0;
        }
        len += n;
    }
    if start < files.len() {
        out.push(&files[start..]);
    }
    out
}

fn launch(os: Os, program: &Path, files: &[PathBuf]) -> Result<(), String> {
    let limit = if os == Os::Windows {
        WIN_ARGS_LIMIT
    } else {
        usize::MAX
    };
    for batch in batches(files, limit) {
        let mut cmd = if os == Os::Mac {
            let mut c = Command::new("/usr/bin/open");
            c.arg("-a").arg(program).arg("--");
            c
        } else {
            Command::new(program)
        };
        cmd.args(batch)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

// Mirrors packages/core/src/uploads/formats.ts plus the .xmp sidecar.
const MEDIA_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "jpe", "png", "webp", "tif", "tiff", "heic", "heif", "hif", "avif", "jp2",
    "jpf", "jpx", "j2k", "j2c", "jxl", "cr2", "cr3", "nef", "nrw", "arw", "raf", "rw2", "orf",
    "dng", "pef", "srw", "crw", "ori", "sr2", "rwl", "x3f", "mrw", "erf", "mp4", "mov", "mts",
    "m2ts", "mxf", "avi", "mkv", "3gp", "crm", "nev", "braw", "r3d", "xmp",
];

fn is_media_file(f: &Path) -> bool {
    f.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| MEDIA_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

#[tauri::command]
pub fn open_in(
    app: AppHandle,
    window: WebviewWindow,
    editor_id: String,
    paths: Vec<String>,
) -> Result<(), String> {
    if !is_app_page(&window) {
        return Err("Not allowed".into());
    }
    let files: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    if files.is_empty()
        || files.len() > MAX_FILES
        || files.iter().any(|f| !f.is_absolute() || !f.is_file())
    {
        return Err("Those files aren't on this computer".into());
    }
    if editor_id == SYSTEM {
        // The system default handler would run programs and scripts, so only media Lifer keeps.
        if !files.iter().all(|f| is_media_file(f)) {
            return Err(crate::named("Lifer only opens photos, videos and sidecars"));
        }
        for f in files {
            app.opener()
                .open_path(f.to_string_lossy(), None::<&str>)
                .map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    let os = current_os();
    if editor_id == OTHER {
        let program = other_editor(&app).ok_or("That editor isn't installed")?;
        return launch(os, &program, &files);
    }
    let editor = EDITORS
        .iter()
        .find(|e| e.id == editor_id)
        .ok_or("Unknown editor")?;
    let program = locate(editor, os, &system_roots(os)).ok_or("That editor isn't installed")?;
    launch(os, &program, &files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn system_open_only_takes_media_files() {
        for ok in ["/p/a.CR3", "/p/b.jpg", "/p/c.mov", "/p/d.xmp"] {
            assert!(is_media_file(Path::new(ok)), "{ok}");
        }
        for bad in [
            "/p/a.exe",
            "/p/b.bat",
            "/p/c.command",
            "/p/d.sh",
            "/p/noext",
            "/p/e.app",
        ] {
            assert!(!is_media_file(Path::new(bad)), "{bad}");
        }
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lifer-editors-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn roots(apps: &Path) -> Roots {
        Roots {
            apps: vec![apps.to_path_buf()],
            path: vec![apps.join("bin")],
        }
    }

    fn ids(found: &[EditorInfo]) -> Vec<&str> {
        found.iter().map(|e| e.id.as_str()).collect()
    }

    #[test]
    fn long_selections_open_in_runs_that_fit_a_windows_command_line() {
        let files: Vec<PathBuf> = (0..200)
            .map(|i| PathBuf::from(format!("C:\\{}\\IMG_{i:04}.CR3", "Ä".repeat(150))))
            .collect();
        let runs = batches(&files, WIN_ARGS_LIMIT);
        assert!(runs.len() > 1);
        assert_eq!(runs.iter().map(|r| r.len()).sum::<usize>(), 200);
        for run in &runs {
            let len: usize = run.iter().map(|f| f.as_os_str().len() + 3).sum();
            assert!(len <= WIN_ARGS_LIMIT);
        }
        assert_eq!(batches(&files, usize::MAX).len(), 1);
        let huge = [PathBuf::from("x".repeat(WIN_ARGS_LIMIT * 2))];
        assert_eq!(batches(&huge, WIN_ARGS_LIMIT).len(), 1);
    }

    #[test]
    fn finds_mac_apps_including_ones_in_a_vendor_folder() {
        let dir = scratch("mac");
        fs::create_dir_all(dir.join("Adobe Photoshop 2025/Adobe Photoshop 2025.app")).unwrap();
        fs::create_dir_all(dir.join("darktable.app")).unwrap();
        fs::create_dir_all(dir.join("Adobe Lightroom.app")).unwrap(); // the cloud app, not Classic
        let found = detect(Os::Mac, &roots(&dir));
        // In Lifer's suggested order, not the folder's.
        assert_eq!(
            ids(&found),
            ["lightroom", "darktable", "photoshop", "system"]
        );
    }

    #[test]
    fn finds_windows_programs_by_folder_and_exe() {
        let dir = scratch("win");
        fs::create_dir_all(dir.join("Adobe/Adobe Lightroom Classic")).unwrap();
        fs::write(dir.join("Adobe/Adobe Lightroom Classic/Lightroom.exe"), b"").unwrap();
        fs::create_dir_all(dir.join("GIMP 2/bin")).unwrap();
        fs::write(dir.join("GIMP 2/bin/gimp-2.10.exe"), b"").unwrap();
        fs::create_dir_all(dir.join("Other")).unwrap();
        fs::write(dir.join("Other/Photoshop.exe"), b"").unwrap();
        let found = detect(Os::Windows, &roots(&dir));
        assert_eq!(ids(&found), ["lightroom-classic", "gimp", "system"]);
    }

    #[test]
    fn finds_linux_commands_on_the_path() {
        let dir = scratch("linux");
        fs::create_dir_all(dir.join("bin")).unwrap();
        fs::write(dir.join("bin/rawtherapee"), b"").unwrap();
        fs::write(dir.join("bin/org.darktable.Darktable"), b"").unwrap(); // a Flatpak export
        assert_eq!(
            ids(&detect(Os::Linux, &roots(&dir))),
            ["darktable", "rawtherapee", "system"]
        );
    }

    #[test]
    fn lists_nothing_when_no_editor_is_installed() {
        let dir = scratch("none");
        assert!(detect(Os::Mac, &roots(&dir)).is_empty());
    }

    #[test]
    fn finds_lightroom_classic_and_mac_only_editors_and_skips_them_on_windows() {
        let dir = scratch("mac2");
        fs::create_dir_all(dir.join("Adobe Lightroom Classic/Adobe Lightroom Classic.app"))
            .unwrap();
        fs::create_dir_all(dir.join("Pixelmator Pro.app")).unwrap();
        fs::create_dir_all(dir.join("Aftershoot.app")).unwrap();
        assert_eq!(
            ids(&detect(Os::Mac, &roots(&dir))),
            [
                "lightroom-classic",
                "aftershoot",
                "pixelmator-pro",
                "system"
            ]
        );
        let win = scratch("win2");
        fs::create_dir_all(win.join("Pixelmator Pro")).unwrap();
        fs::write(win.join("Pixelmator Pro/pixelmator.exe"), b"").unwrap();
        assert!(detect(Os::Windows, &roots(&win)).is_empty());
    }

    #[test]
    fn names_a_picked_app_by_its_file() {
        assert_eq!(
            other_info(Path::new("/Applications/ON1 Photo RAW.app")).name,
            "ON1 Photo RAW"
        );
    }
}
