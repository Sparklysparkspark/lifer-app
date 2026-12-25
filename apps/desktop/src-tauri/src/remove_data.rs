//! Settings > Remove all Lifer data: deletes everything Lifer keeps on this computer (its database,
//! thumbnails, downloads, settings, logs and caches) and quits, so dragging the app to the Trash
//! then leaves nothing behind. Photo libraries are never deleted, including the default one, which
//! lives inside the app data folder.

use crate::APP_NAME;
use std::path::{Component, Path, PathBuf};
use tauri::{AppHandle, Manager, WebviewWindow};

use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::security::is_app_page;
use crate::{api, local_inference, store};

const NOT_ALLOWED: &str = "Not allowed from this page.";
const WEBVIEW_DIR: &str = "EBWebView";

/// A path with `.` and `..` resolved, through the real path when it exists, so a symlinked or
/// relative spelling of a library folder still counts as inside the folder it's in.
fn normalized(path: &Path) -> PathBuf {
    if let Ok(real) = std::fs::canonicalize(path) {
        return real;
    }
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other),
        }
    }
    out
}

/// What to delete so that every `root` goes, except the `keep` folders and what's in them: a root
/// with nothing to keep inside goes whole; otherwise each of its entries is handled the same way.
/// A library another app of the family owns (`me` is this app's identifier) is kept too.
pub(crate) fn plan(roots: &[PathBuf], keep: &[PathBuf], me: &str) -> Vec<PathBuf> {
    let mut keep: Vec<PathBuf> = keep.iter().map(|k| normalized(k)).collect();
    for root in roots {
        foreign_libraries(&normalized(root), me, &mut keep);
    }
    let mut out = Vec::new();
    let mut seen = Vec::new();
    for root in roots {
        let root = normalized(root);
        if !root.exists() || seen.iter().any(|s: &PathBuf| root.starts_with(s)) {
            continue;
        }
        seen.push(root.clone());
        collect(&root, &keep, &mut out);
    }
    out
}

/// Every folder under `dir` that another app's library-owner file claims, wherever it sits.
fn foreign_libraries(dir: &Path, me: &str, out: &mut Vec<PathBuf>) {
    if crate::family::library_owner(dir).is_some_and(|owner| owner != me) {
        out.push(dir.to_path_buf());
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        // Not through links: they're removed as links, never followed.
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            foreign_libraries(&entry.path(), me, out);
        }
    }
}

fn collect(path: &Path, keep: &[PathBuf], out: &mut Vec<PathBuf>) {
    // A kept folder, or one inside a kept folder: leave it alone.
    if keep.iter().any(|k| path.starts_with(k)) {
        return;
    }
    // Nothing to keep inside: it goes whole.
    if !keep.iter().any(|k| k.starts_with(path)) || !path.is_dir() {
        out.push(path.to_path_buf());
        return;
    }
    if let Ok(entries) = std::fs::read_dir(path) {
        for entry in entries.flatten() {
            collect(&entry.path(), keep, out);
        }
    }
}

/// This app's own settings folder: ~/.lifer for Lifer, ~/.beaver for Beaver, never the other's.
fn settings_dir(home: &Path) -> PathBuf {
    home.join(crate::SETTINGS_DIR)
}

/// The `dataDir` in the API's settings.json, if the file has one.
fn settings_data_dir(path: &Path) -> Option<PathBuf> {
    let text = std::fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    value
        .get("dataDir")?
        .as_str()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

// The API's holding folders (APP_DATA_DIR is app-data): photos not yet in the library live
// only here.
const HOLDING_DIRS: &[&str] = &["library-incoming", "app-imports"];

fn holds_photos(app_data: &Path) -> bool {
    fn has_file(dir: &Path) -> bool {
        std::fs::read_dir(dir).is_ok_and(|entries| {
            entries
                .flatten()
                .any(|e| !e.path().is_dir() || has_file(&e.path()))
        })
    }
    HOLDING_DIRS
        .iter()
        .any(|d| has_file(&app_data.join("app-data").join(d)))
}

#[tauri::command]
pub(crate) async fn remove_all_data(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    // Only the app's own pages, never a connected server's: a server, or anyone on its network,
    // must not be able to wipe someone's data.
    if !is_app_page(&window) {
        return Err(NOT_ALLOWED.into());
    }
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Couldn't resolve a folder: {e}"))?;
    if holds_photos(&app_data) {
        return Err("Some photos are still waiting to be saved to your library. Connect your library drive and let them finish, then try again.".into());
    }
    // Asked natively as well as on the page, so script in the page alone can't delete anything.
    let mut message = crate::named(
        "This deletes Lifer's database on this computer (your collection, captures, albums and settings), along with its thumbnails, downloaded regions and caches, then quits Lifer.\n\nYour photo folders are not touched. Other apps you installed stay installed; each has its own uninstaller. This can't be undone.",
    );
    let backups = backup_names(&crate::handover::backups_dir(&app_data));
    if !backups.is_empty() {
        message.push_str(&format!(
            "\n\nYour library backups go too: {}.",
            backups.join(", ")
        ));
    }
    let dialog = app
        .dialog()
        .message(message)
        .title(crate::named("Remove all Lifer data?"))
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Remove All Data".into(),
            "Cancel".into(),
        ));
    let confirmed = tauri::async_runtime::spawn_blocking(move || dialog.blocking_show())
        .await
        .unwrap_or(false);
    if !confirmed {
        return Err("Nothing was removed.".into());
    }
    let paths = app.path();
    let resolve =
        |r: tauri::Result<PathBuf>| r.map_err(|e| format!("Couldn't resolve a folder: {e}"));
    let mut roots = vec![
        app_data.clone(),
        resolve(paths.app_local_data_dir())?,
        resolve(paths.app_cache_dir())?,
        resolve(paths.app_log_dir())?,
    ];
    let home = paths.home_dir().ok();
    // WKWebView keeps the window's own storage here: named after the bundle identifier, or after
    // the executable when run outside a bundle (a dev build).
    if let (Some(home), true) = (&home, cfg!(target_os = "macos")) {
        let webkit = home.join("Library").join("WebKit");
        roots.push(webkit.join(&app.config().identifier));
        if let Some(exe) = std::env::current_exe()
            .ok()
            .and_then(|p| p.file_stem().map(|s| s.to_owned()))
        {
            roots.push(webkit.join(exe));
        }
    }
    // The live webview holds its storage in memory and writes it back on quit, which would bring
    // back a saved theme or remembered view after the files go.
    let _ = window.clear_all_browsing_data();

    // Photo libraries stay: the default one (inside app data), any the user chose, and one that
    // moved to another app of the family.
    let mut keep = vec![app_data.join("data")];
    keep.extend(crate::handover::read(&app_data).map(|m| m.library_folder));
    // Each app owns its manifest (and its own data, wherever it keeps it); Lifer's own records of
    // them go: approvals, grants in the database, downloaded installers and anything cached.
    keep.push(app_data.join("plugins"));
    if let Some(cfg) = store::read_config(&app_data) {
        keep.extend(cfg.data_dir.into_iter().map(PathBuf::from));
        keep.extend(cfg.last_local_data_dir.into_iter().map(PathBuf::from));
    }
    // The server also reads a library folder from its settings.json when nothing else sets one.
    if let Some(home) = &home {
        keep.extend(settings_data_dir(&settings_dir(home).join("settings.json")));
    }
    let doomed = plan(&roots, &keep, &app.config().identifier);

    // Nothing may hold these files open: running apps, the local server, its database and local
    // matching. Apps go first, while the API can still withdraw their tickets.
    let host = app.state::<crate::plugins::PluginHost>().inner().clone();
    let _ = tauri::async_runtime::spawn_blocking(move || host.stop_all()).await;
    api::stop_api_async(&app).await;
    local_inference::stop(&app);

    let mut failed = Vec::new();
    for path in doomed {
        remove(&path, &mut failed);
    }
    if let Some(home) = home {
        // Only the settings file: ~/.lifer is also the recovery folder of a library kept in the
        // home folder itself.
        let dot_lifer = settings_dir(&home);
        let _ = std::fs::remove_file(dot_lifer.join("settings.json"));
        let _ = std::fs::remove_dir(&dot_lifer);
        // The database engine Lifer versions before 0.10 downloaded; Beaver never had it.
        if !cfg!(feature = "beaver") {
            let _ = std::fs::remove_dir_all(home.join(".theseus").join("postgresql"));
        }
    }
    // WebView2 locks its EBWebView folder while the window is open; it holds nothing of the user's.
    let left: Vec<String> = failed
        .iter()
        .filter(|p| p.file_name().is_none_or(|n| n != WEBVIEW_DIR))
        .map(|p| p.display().to_string())
        .collect();
    if !left.is_empty() {
        return Err(format!(
            "{APP_NAME} couldn't remove everything. Quit {APP_NAME}, then delete these yourself: {}",
            left.join(", ")
        ));
    }
    app.exit(0);
    Ok(())
}

/// The library backups a bring-over or Move back set aside, by name.
fn backup_names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| !n.starts_with('.'))
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

/// Deletes `path`, a folder entry by entry so one that can't go doesn't stop its siblings, and
/// adds what couldn't be deleted to `failed`.
fn remove(path: &Path, failed: &mut Vec<PathBuf>) {
    let entries = match std::fs::read_dir(path) {
        Ok(entries) if !path.is_symlink() => entries,
        _ => return remove_one(path, failed),
    };
    let before = failed.len();
    for entry in entries.flatten() {
        remove_one(&entry.path(), failed);
    }
    // A folder still holding something that failed is already reported through that entry.
    if failed.len() == before {
        if let Err(e) = std::fs::remove_dir(path) {
            eprintln!("[remove_data] couldn't remove {}: {e}", path.display());
            failed.push(path.to_path_buf());
        }
    }
}

fn remove_one(path: &Path, failed: &mut Vec<PathBuf>) {
    let removed = if path.is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    };
    if let Err(e) = removed {
        eprintln!("[remove_data] couldn't remove {}: {e}", path.display());
        failed.push(path.to_path_buf());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ME: &str = "app.lifer.desktop";

    #[test]
    fn removes_only_this_apps_own_settings_folder() {
        let home = Path::new("/home/someone");
        let expected = if cfg!(feature = "beaver") {
            ".beaver"
        } else {
            ".lifer"
        };
        assert_eq!(settings_dir(home), home.join(expected));
    }

    fn temp(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("lifer-remove-data-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn touch(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"x").unwrap();
    }

    #[test]
    fn deletes_everything_but_the_default_library_inside_app_data() {
        let root = temp("default");
        let app_data = root.join("app.lifer.desktop");
        touch(
            &app_data
                .join("app-data")
                .join("postgres-data")
                .join("PG_VERSION"),
        );
        touch(&app_data.join("desktop-config.json"));
        touch(&app_data.join("data").join("Birds").join("heron.jpg"));

        let mut doomed = plan(
            std::slice::from_ref(&app_data),
            &[app_data.join("data")],
            ME,
        );
        doomed.sort();
        let app_data = normalized(&app_data);
        assert_eq!(
            doomed,
            vec![
                app_data.join("app-data"),
                app_data.join("desktop-config.json")
            ]
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn keeps_a_chosen_library_nested_deeper_inside_a_deleted_folder() {
        let root = temp("nested");
        let cache = root.join("cache");
        touch(&cache.join("models").join("bioclip.onnx"));
        touch(&cache.join("odd").join("place").join("photos").join("a.jpg"));
        touch(&cache.join("odd").join("other.txt"));

        let mut doomed = plan(
            std::slice::from_ref(&cache),
            &[cache.join("odd").join("place").join("photos")],
            ME,
        );
        doomed.sort();
        let cache = normalized(&cache);
        assert_eq!(
            doomed,
            vec![cache.join("models"), cache.join("odd").join("other.txt")]
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_library_outside_every_root_leaves_the_roots_whole_and_missing_roots_are_skipped() {
        let root = temp("outside");
        let app_data = root.join("app-data");
        touch(&app_data.join("desktop-config.json"));
        let library = root.join("Pictures").join("Wildlife");
        touch(&library.join("a.jpg"));

        let doomed = plan(
            &[app_data.clone(), root.join("never-created")],
            std::slice::from_ref(&library),
            ME,
        );
        assert_eq!(doomed, vec![normalized(&app_data)]);
        assert!(library.join("a.jpg").exists());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_library_that_is_the_root_itself_keeps_the_whole_root() {
        let root = temp("same");
        touch(&root.join("a.jpg"));
        assert!(plan(std::slice::from_ref(&root), std::slice::from_ref(&root), ME).is_empty());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn an_entry_that_cant_be_deleted_doesnt_stop_its_siblings() {
        use std::os::unix::fs::PermissionsExt;
        let root = temp("locked");
        let dir = root.join("cache");
        touch(&dir.join("EBWebView").join("lock"));
        touch(&dir.join("models").join("bioclip.onnx"));
        touch(&dir.join("gpu-runtime").join("lib.so"));
        let locked = dir.join("EBWebView");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o500)).unwrap();

        let mut failed = Vec::new();
        remove(&dir, &mut failed);
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(failed, vec![locked.clone()]);
        assert!(!dir.join("models").exists() && !dir.join("gpu-runtime").exists());
        assert!(locked.exists());

        // Once nothing is held, the emptied folder goes too.
        let mut failed = Vec::new();
        remove(&dir, &mut failed);
        assert!(failed.is_empty() && !dir.exists());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn keeps_each_apps_manifest_and_drops_lifers_records_of_it() {
        let root = temp("plugins");
        let app_data = root.join("app.lifer.desktop");
        touch(&app_data.join("plugins").join("com.example.app.json"));
        touch(&app_data.join("plugin-approvals.json"));
        touch(
            &app_data
                .join("downloads")
                .join("apps")
                .join("com.example.app")
                .join("x.dmg"),
        );

        let mut doomed = plan(
            std::slice::from_ref(&app_data),
            &[app_data.join("data"), app_data.join("plugins")],
            ME,
        );
        doomed.sort();
        let app_data = normalized(&app_data);
        assert_eq!(
            doomed,
            vec![
                app_data.join("downloads"),
                app_data.join("plugin-approvals.json")
            ]
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_library_another_app_owns_is_kept_and_backups_are_listed() {
        let root = temp("owned");
        let app_data = root.join(ME);
        touch(&app_data.join("desktop-config.json"));
        let old = app_data.join("app-data").join("Old Library");
        touch(&old.join("library-owner.json"));
        std::fs::write(
            old.join("library-owner.json"),
            r#"{"identifier":"app.lifer.beaver","name":"Beaver","exe":"/x/Beaver"}"#,
        )
        .unwrap();
        touch(&old.join("heron.jpg"));
        // This app's own library-owner file is no reason to keep a folder no one chose.
        touch(&app_data.join("Mine").join("library-owner.json"));
        std::fs::write(
            app_data.join("Mine").join("library-owner.json"),
            format!(r#"{{"identifier":"{ME}","name":"Lifer","exe":"/x/Lifer"}}"#),
        )
        .unwrap();
        let backups = crate::handover::backups_dir(&app_data);
        touch(
            &backups
                .join("2026-12-24 Lifer before moving back")
                .join("PG_VERSION"),
        );

        let mut doomed = plan(std::slice::from_ref(&app_data), &[], ME);
        doomed.sort();
        let app_data = normalized(&app_data);
        assert_eq!(
            doomed,
            vec![
                app_data.join("Mine"),
                app_data.join("app-data").join("library-backups"),
                app_data.join("desktop-config.json")
            ]
        );
        assert_eq!(
            backup_names(&backups),
            vec!["2026-12-24 Lifer before moving back".to_string()]
        );
        assert!(backup_names(&root.join("none")).is_empty());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn reads_the_library_folder_from_the_settings_file() {
        let root = temp("settings");
        let settings = root.join("settings.json");
        assert_eq!(settings_data_dir(&settings), None);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            &settings,
            r#"{"dataDir":"/Volumes/Photos/Lifer","other":1}"#,
        )
        .unwrap();
        assert_eq!(
            settings_data_dir(&settings),
            Some(PathBuf::from("/Volumes/Photos/Lifer"))
        );
        std::fs::write(&settings, r#"{"dataDir":""}"#).unwrap();
        assert_eq!(settings_data_dir(&settings), None);
        std::fs::write(&settings, "not json").unwrap();
        assert_eq!(settings_data_dir(&settings), None);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn photos_waiting_in_a_holding_folder_block_removal() {
        let app_data = temp("holding");
        assert!(!holds_photos(&app_data));
        std::fs::create_dir_all(app_data.join("app-data/app-imports/batch/empty")).unwrap();
        assert!(!holds_photos(&app_data), "empty folders hold nothing");
        touch(&app_data.join("app-data/library-incoming/2026/bird.jpg"));
        assert!(holds_photos(&app_data));
        std::fs::remove_dir_all(&app_data).unwrap();
    }
}
