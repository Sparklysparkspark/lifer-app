// The handover marker: handed-over.json in an app's data folder says its library now lives in
// another app of the family. With it the app opens neither its database nor its library, even
// when the library's drive is unplugged and its owner file can't be read.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, WebviewWindow};

const MARKER: &str = "handed-over.json";

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Marker {
    /// The identifier of the app the library went to.
    pub to: String,
    pub name: String,
    /// What to launch for Open.
    pub exe: PathBuf,
    /// Seconds since 1970.
    pub at: u64,
    pub library_folder: PathBuf,
}

/// None without a marker. A torn or unreadable one still counts (an empty marker), so the moved
/// page shows rather than the old database.
pub(crate) fn read(app_data: &Path) -> Option<Marker> {
    let path = app_data.join(MARKER);
    if !path.exists() {
        return None;
    }
    Some(
        std::fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default(),
    )
}

// The bring-over switch writes it.
#[allow(dead_code)]
pub(crate) fn write(app_data: &Path, marker: &Marker) -> std::io::Result<()> {
    let json = serde_json::to_vec_pretty(marker).map_err(std::io::Error::other)?;
    crate::fsutil::write_atomic(&app_data.join(MARKER), &json, None)
}

pub(crate) fn clear(app_data: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(app_data.join(MARKER)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// The other app's data folder: the one place either app names the other's folders.
pub(crate) fn sibling_app_data(app: &AppHandle, identifier: &str) -> Option<PathBuf> {
    sibling_of(&app.path().app_data_dir().ok()?, identifier)
}

fn sibling_of(app_data: &Path, identifier: &str) -> Option<PathBuf> {
    // A torn marker names no app: never resolve to the parent folder itself.
    if identifier.is_empty() {
        return None;
    }
    Some(app_data.parent()?.join(identifier))
}

/// The app the library went to was removed from this computer, along with its copy.
pub(crate) fn other_copy_gone(app: &AppHandle, marker: &Marker) -> bool {
    sibling_app_data(app, &marker.to).is_some_and(|dir| !dir.exists())
}

/// Folders set aside by a bring-over or Move back: kept until the person removes them.
pub(crate) fn backups_dir(app_data: &Path) -> PathBuf {
    app_data.join("app-data").join("library-backups")
}

/// The moved page's "Open my library as it was": only once the other app's copy is gone. Takes
/// the library back, then starts as usual.
#[tauri::command]
pub(crate) async fn handover_use_old_copy(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<(), String> {
    if !crate::family::from_bundled_page(&window) {
        return Err("Not allowed from this page.".into());
    }
    let app_data = crate::app_data_dir(&app);
    let Some(marker) = read(&app_data) else {
        return Ok(());
    };
    if !other_copy_gone(&app, &marker) {
        return Err(format!(
            "{} still has your library. Open it there.",
            marker.name
        ));
    }
    // Owner first: a crash before the marker goes just shows this page again.
    crate::family::take_library_back(&app, &marker.library_folder)?;
    clear(&app_data).map_err(|_| "Couldn't open your library. Try again.".to_string())?;
    crate::family::start_after_page(&app, &window)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("lifer-handover-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_marker_reads_back_and_clears() {
        let dir = scratch("roundtrip");
        assert_eq!(read(&dir), None);
        let marker = Marker {
            to: "app.lifer.beaver".into(),
            name: "Beaver".into(),
            exe: "/Applications/Beaver.app/Contents/MacOS/Beaver".into(),
            at: 1_766_534_400,
            library_folder: "/Volumes/Archive A/Family Trips".into(),
        };
        write(&dir, &marker).unwrap();
        assert_eq!(read(&dir), Some(marker));
        clear(&dir).unwrap();
        assert_eq!(read(&dir), None);
        // Clearing twice is fine.
        clear(&dir).unwrap();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_torn_marker_counts_as_present() {
        let dir = scratch("torn");
        std::fs::write(dir.join(MARKER), "{\"to\":\"app.lifer.bea").unwrap();
        assert_eq!(read(&dir), Some(Marker::default()));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_sibling_is_beside_this_apps_folder() {
        let lifer = Path::new("/data/app.lifer.desktop");
        assert_eq!(
            sibling_of(lifer, "app.lifer.beaver"),
            Some(PathBuf::from("/data/app.lifer.beaver"))
        );
        assert_eq!(sibling_of(lifer, ""), None);
    }
}
