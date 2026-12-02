// A page's drop event never says where a dropped folder is, and Tauri's own drag-drop events
// would end HTML5 drops in the page (and all in-page dragging on Windows). On macOS the drag
// pasteboard still holds what was dropped, so after a drop the page asks here for its folders.

use std::path::PathBuf;
use tauri::WebviewWindow;

use crate::security::is_local_api;

/// The folders in the last drop, or None where this computer can't say (Windows, Linux).
#[tauri::command]
pub(crate) fn dropped_folders(window: WebviewWindow) -> Result<Option<Vec<String>>, String> {
    if !window.url().is_ok_and(|u| is_local_api(&u)) {
        return Err("Not allowed".into());
    }
    Ok(drag_pasteboard_urls().map(|urls| folders_in(&urls)))
}

fn folders_in(file_urls: &[String]) -> Vec<String> {
    file_urls
        .iter()
        .filter_map(|u| url::Url::parse(u).ok()?.to_file_path().ok())
        .filter(|p: &PathBuf| p.is_dir())
        .map(|p| p.to_string_lossy().trim_end_matches('/').to_string())
        .collect()
}

#[cfg(target_os = "macos")]
fn drag_pasteboard_urls() -> Option<Vec<String>> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardNameDrag, NSPasteboardTypeFileURL};
    let board = NSPasteboard::pasteboardWithName(unsafe { NSPasteboardNameDrag });
    let items = board.pasteboardItems().unwrap_or_default();
    Some(
        items
            .iter()
            .filter_map(|item| item.stringForType(unsafe { NSPasteboardTypeFileURL }))
            .map(|s| s.to_string())
            .collect(),
    )
}

#[cfg(not(target_os = "macos"))]
fn drag_pasteboard_urls() -> Option<Vec<String>> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_folders_that_exist() {
        let dir = std::env::temp_dir().join("lifer-dropped-folders-test");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("photo.jpg");
        std::fs::write(&file, b"x").unwrap();
        let url = |p: &std::path::Path| url::Url::from_file_path(p).unwrap().to_string();
        let found = folders_in(&[
            url(&dir),
            url(&file),
            url(&dir.join("gone")),
            "not a url".into(),
        ]);
        assert_eq!(
            found,
            vec![dir.to_string_lossy().trim_end_matches('/').to_string()]
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
