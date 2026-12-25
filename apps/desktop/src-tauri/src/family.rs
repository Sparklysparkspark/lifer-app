// One app of the family (Lifer, Beaver) open at a time: they share the local API's port. A
// library also records which app owns it, so two apps never write one library.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_autostart::ManagerExt as _;

use crate::handover;

const FAMILY_DIR: &str = ".lifer-family";
const LOCK_FILE: &str = "running.json";
const OWNER_FILE: &str = "library-owner.json";
const PAGE: &str = "family.html";
/// Asks the running app (through its single-instance handler) to quit so this one can open.
pub(crate) const YIELD_ARG: &str = "--yield";
/// Opens the moved page with its Move back already started (the other app's Move back).
pub(crate) const MOVE_BACK_ARG: &str = "--move-back";
const OWNED_PREFIX: &str = "This library belongs to ";
const MOVED: &str = "This library now lives in another app.";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct FamilyApp {
    pub(crate) identifier: String,
    pub(crate) name: String,
    // What to launch for Open.
    pub(crate) exe: PathBuf,
    // Only in running.json: the pid and the program it runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) program: Option<PathBuf>,
}

// The app the family page's buttons act on.
static OTHER: Mutex<Option<FamilyApp>> = Mutex::new(None);

fn set_other(app: FamilyApp) {
    *OTHER.lock().unwrap_or_else(|e| e.into_inner()) = Some(app);
}

fn other() -> Option<FamilyApp> {
    OTHER.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

pub(crate) fn this_app(app: &AppHandle, pid: Option<u32>) -> FamilyApp {
    let program = std::env::current_exe().ok();
    // An AppImage runs from a mount that goes away when it quits; $APPIMAGE is the file itself.
    let exe = std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .or_else(|| program.clone())
        .unwrap_or_default();
    FamilyApp {
        identifier: app.config().identifier.clone(),
        name: crate::APP_NAME.into(),
        exe,
        program: pid.and(program),
        pid,
    }
}

fn family_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().home_dir().ok().map(|home| home.join(FAMILY_DIR))
}

// A torn or unreadable file counts as absent.
fn read<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

fn write(path: &Path, app: &FamilyApp) -> std::io::Result<()> {
    let json = serde_json::to_vec_pretty(app).map_err(std::io::Error::other)?;
    crate::fsutil::write_atomic(path, &json, None)
}

// The recorded pid still runs the recorded program: a pid reused after a crash or reboot doesn't
// count.
fn same_program(running: &str, exe: &Path) -> bool {
    let running = Path::new(running.trim())
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let exe = exe
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    // Linux's ps shows at most 15 characters of the name.
    !running.is_empty() && exe.starts_with(&running)
}

#[cfg(unix)]
fn is_running(pid: u32, exe: &Path) -> bool {
    match std::process::Command::new(crate::embedded_db::PS)
        .args(["-p", &pid.to_string(), "-o", "comm="])
        .output()
    {
        Ok(out) => same_program(&String::from_utf8_lossy(&out.stdout), exe),
        // ps couldn't run: can't tell, so assume it runs and let the person choose.
        Err(_) => true,
    }
}

#[cfg(windows)]
fn is_running(pid: u32, exe: &Path) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    // SAFETY: plain Win32 calls on a handle opened and closed here.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut code = 0u32;
        let alive = GetExitCodeProcess(handle, &mut code) != 0 && code == STILL_ACTIVE as u32;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let named =
            QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) != 0;
        CloseHandle(handle);
        alive && named && same_program(&String::from_utf16_lossy(&buf[..len as usize]), exe)
    }
}

/// Takes the lock unless another family app holds it and still runs; a stale lock is taken over.
fn claim(dir: &Path, me: &FamilyApp) -> Result<(), FamilyApp> {
    let path = dir.join(LOCK_FILE);
    if let Some(holder) = read::<FamilyApp>(&path) {
        let live = holder.identifier != me.identifier
            && holder.pid.is_some_and(|pid| {
                is_running(pid, holder.program.as_deref().unwrap_or(&holder.exe))
            });
        if live {
            return Err(holder);
        }
    }
    // shortcut: two family apps launched in the same instant can both claim; the port check in
    // api.rs still stops the second server.
    if let Err(e) = write(&path, me) {
        eprintln!("[family] couldn't write {}: {e}", path.display());
    }
    Ok(())
}

fn release_in(dir: &Path, pid: u32) {
    let path = dir.join(LOCK_FILE);
    if read::<FamilyApp>(&path).is_some_and(|holder| holder.pid == Some(pid)) {
        let _ = std::fs::remove_file(path);
    }
}

/// The lock is removed on a clean quit; a crash leaves it for the next launch to see is stale.
pub(crate) fn release(app: &AppHandle) {
    if let Some(dir) = family_dir(app) {
        release_in(&dir, std::process::id());
    }
}

/// A library another app owns is refused; an unowned one becomes this app's.
fn claim_library(library: &Path, me: &FamilyApp) -> Result<(), FamilyApp> {
    // A library folder that isn't there (an unplugged drive) is never made here.
    if !library.is_dir() {
        return Ok(());
    }
    let path = library.join(OWNER_FILE);
    match read::<FamilyApp>(&path) {
        Some(owner) if owner.identifier != me.identifier => Err(owner),
        Some(_) => Ok(()),
        None => {
            if let Err(e) = write(&path, me) {
                eprintln!("[family] couldn't write {}: {e}", path.display());
            }
            Ok(())
        }
    }
}

/// The identifier of the app that owns the library at `folder`, if it records one.
pub(crate) fn library_owner(folder: &Path) -> Option<String> {
    library_owner_app(folder).map(|owner| owner.identifier)
}

pub(crate) fn library_owner_app(folder: &Path) -> Option<FamilyApp> {
    read::<FamilyApp>(&folder.join(OWNER_FILE))
}

/// Makes `to` the library's owner: after a bring-over or Move back, the old owner then refuses it.
pub(crate) fn hand_library_to(library: &Path, to: &FamilyApp) -> Result<(), String> {
    if !library.is_dir() {
        return Err("Connect the drive that holds your library, then try again.".into());
    }
    let owner = FamilyApp {
        pid: None,
        program: None,
        ..to.clone()
    };
    write(&library.join(OWNER_FILE), &owner)
        .map_err(|_| "Couldn't update your library folder. Try again.".into())
}

pub(crate) fn take_library_back(app: &AppHandle, library: &Path) -> Result<(), String> {
    hand_library_to(library, &this_app(app, None))
}

/// Before the database starts: refuse a library that moved to another app, or that another app
/// of the family owns.
pub(crate) fn check_library_owner(app: &AppHandle, library: &Path) -> Result<(), String> {
    check_owner_in(&crate::app_data_dir(app), library, &this_app(app, None))
}

pub(crate) fn check_owner_in(
    app_data: &Path,
    library: &Path,
    me: &FamilyApp,
) -> Result<(), String> {
    if handover::read(app_data).is_some() {
        return Err(MOVED.into());
    }
    claim_library(library, me).map_err(|owner| {
        let message = format!("{OWNED_PREFIX}{}.", owner.name);
        set_other(owner);
        message
    })
}

/// The family page for a start_api error from check_library_owner.
pub(crate) fn show_if_owned_library(window: &WebviewWindow, error: &str) -> bool {
    if error == MOVED {
        let app_data = crate::app_data_dir(window.app_handle());
        show_moved(window, &handover::read(&app_data).unwrap_or_default());
        return true;
    }
    let Some(other) = other().filter(|_| error.starts_with(OWNED_PREFIX)) else {
        return false;
    };
    show_page(window, &[("other", &other.name), ("library", "1")]);
    true
}

/// "Your library now lives in Beaver": Open it there or Move back, or, once that app and its
/// copy are gone, open the library as it was.
fn show_moved(window: &WebviewWindow, marker: &handover::Marker) {
    let gone = handover::other_copy_gone(window.app_handle(), marker);
    set_other(FamilyApp {
        identifier: marker.to.clone(),
        name: marker.name.clone(),
        exe: marker.exe.clone(),
        pid: None,
        program: None,
    });
    let at = marker.at.to_string();
    // Launched by the other app's Move back: the page starts it at once.
    let move_back = std::env::args().any(|a| a == MOVE_BACK_ARG);
    show_page(
        window,
        &[
            ("other", &marker.name),
            ("moved", "1"),
            ("gone", if gone { "1" } else { "0" }),
            ("at", &at),
            ("moveBack", if move_back { "1" } else { "0" }),
        ],
    );
}

fn show_page(window: &WebviewWindow, pairs: &[(&str, &str)]) {
    let fragment = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(pairs)
        .finish();
    let page = format!(
        "{}#{fragment}",
        crate::security::bundled_page_url(window.app_handle(), PAGE)
    );
    if let Ok(url) = page.parse() {
        let _ = window.navigate(url);
    }
    crate::tray::show_main_window(window.app_handle());
}

/// At startup, before the database or the API: false when another app of the family runs, and
/// the window shows the family page instead.
pub(crate) fn claim_at_startup(window: &WebviewWindow) -> bool {
    let app = window.app_handle();
    // Read before anything else: a library that moved to another app is never opened here.
    if let Some(marker) = handover::read(&crate::app_data_dir(app)) {
        if crate::companion::started_hidden() {
            // Started at login: the other app opens the library now, so this one stays off.
            let _ = app.autolaunch().disable();
            app.exit(0);
        } else {
            show_moved(window, &marker);
        }
        return false;
    }
    let Some(dir) = family_dir(app) else {
        return true;
    };
    match claim(&dir, &this_app(app, Some(std::process::id()))) {
        Ok(()) => true,
        Err(holder) => {
            show_page(window, &[("other", &holder.name), ("library", "0")]);
            set_other(holder);
            false
        }
    }
}

pub(crate) fn launch(exe: &Path, args: &[&str]) -> std::io::Result<()> {
    // Through Launch Services on macOS, so the app comes to the front; -n hands the arguments to
    // a copy that passes them to the running one.
    #[cfg(target_os = "macos")]
    if let Some(bundle) = exe
        .ancestors()
        .find(|p| p.extension().is_some_and(|e| e == "app"))
    {
        let mut open = std::process::Command::new("/usr/bin/open");
        open.arg("-n").arg("-a").arg(bundle);
        if !args.is_empty() {
            open.arg("--args").args(args);
        }
        return open.spawn().map(|_| ());
    }
    std::process::Command::new(exe)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
}

pub(crate) fn from_bundled_page(window: &WebviewWindow) -> bool {
    window
        .url()
        .is_ok_and(|url| crate::security::is_bundled_page(window.app_handle(), &url))
}

const NOT_ALLOWED: &str = "Not allowed from this page.";

/// Open: the other app's single-instance handler shows its window, then this app quits.
#[tauri::command]
pub(crate) fn family_open_other(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    if !from_bundled_page(&window) {
        return Err(NOT_ALLOWED.into());
    }
    let other = other().ok_or("Nothing to open.")?;
    // Held when this app refused the other's library; free it so the other doesn't wait on it.
    release(&app);
    launch(&other.exe, &[]).map_err(|e| format!("Couldn't open {}: {e}", other.name))?;
    app.exit(0);
    Ok(())
}

fn start(app: &AppHandle, window: &WebviewWindow) {
    if let Ok(url) = crate::security::bundled_page_url(app, "index.html").parse() {
        let _ = window.navigate(url);
    }
    tauri::async_runtime::spawn(crate::apply_config(app.clone(), window.clone()));
}

/// From the moved page, which started nothing: take the family lock, then start as usual.
pub(crate) fn start_after_page(app: &AppHandle, window: &WebviewWindow) -> Result<(), String> {
    let dir = family_dir(app).ok_or("Couldn't find your home folder.")?;
    claim(&dir, &this_app(app, Some(std::process::id())))
        .map_err(|holder| format!("{} is open. Quit it, then try again.", holder.name))?;
    start(app, window);
    Ok(())
}

/// Takes the family lock from the moved page, waiting while the other app quits.
pub(crate) async fn claim_waiting(app: &AppHandle) -> Result<(), String> {
    let dir = family_dir(app).ok_or("Couldn't find your home folder.")?;
    let me = this_app(app, Some(std::process::id()));
    let mut holder = None;
    for _ in 0..120 {
        match claim(&dir, &me) {
            Ok(()) => return Ok(()),
            Err(h) => holder = Some(h),
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    let name = holder.map_or_else(|| "The other app".to_string(), |h| h.name);
    Err(format!("{name} is still open. Quit it, then try again."))
}

/// Quit the other and open this one: it quits cleanly on --yield, and this app starts once its
/// lock is free.
#[tauri::command]
pub(crate) async fn family_take_over(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    if !from_bundled_page(&window) {
        return Err(NOT_ALLOWED.into());
    }
    let other = other().ok_or("Nothing to quit.")?;
    let dir = family_dir(&app).ok_or("Couldn't find your home folder.")?;
    launch(&other.exe, &[YIELD_ARG]).map_err(|e| format!("Couldn't reach {}: {e}", other.name))?;
    let me = this_app(&app, Some(std::process::id()));
    // A large library can take a while to close its database.
    for _ in 0..120 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        if claim(&dir, &me).is_ok() {
            start(&app, &window);
            return Ok(());
        }
    }
    Err(format!(
        "{} is still open. Quit it, then try again.",
        other.name
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lifer-family-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn app(identifier: &str, pid: Option<u32>, exe: PathBuf) -> FamilyApp {
        FamilyApp {
            identifier: identifier.into(),
            name: identifier.into(),
            program: pid.map(|_| exe.clone()),
            exe,
            pid,
        }
    }

    fn this_test() -> PathBuf {
        std::env::current_exe().unwrap()
    }

    #[test]
    fn a_live_lock_from_the_other_app_is_respected() {
        let dir = scratch("live");
        let beaver = app("beaver", Some(std::process::id()), this_test());
        write(&dir.join(LOCK_FILE), &beaver).unwrap();
        assert_eq!(
            claim(&dir, &app("lifer", Some(1), this_test())),
            Err(beaver.clone())
        );
        // Releasing someone else's lock leaves it.
        release_in(&dir, 1);
        assert_eq!(read::<FamilyApp>(&dir.join(LOCK_FILE)), Some(beaver));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_stale_lock_is_taken_over_and_released_on_quit() {
        let dir = scratch("stale");
        let lifer = app("lifer", Some(std::process::id()), this_test());
        // A dead pid, and a live pid now running some other program.
        for holder in [
            app("beaver", Some(0x7fff_fff0), this_test()),
            app(
                "beaver",
                Some(std::process::id()),
                PathBuf::from("/x/SomethingElse"),
            ),
        ] {
            write(&dir.join(LOCK_FILE), &holder).unwrap();
            assert_eq!(claim(&dir, &lifer), Ok(()));
            assert_eq!(read::<FamilyApp>(&dir.join(LOCK_FILE)), Some(lifer.clone()));
        }
        // Its own lock from a crashed launch is no conflict either.
        assert_eq!(claim(&dir, &lifer), Ok(()));
        release_in(&dir, std::process::id());
        assert!(!dir.join(LOCK_FILE).exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_torn_lock_counts_as_none() {
        let dir = scratch("torn");
        std::fs::write(dir.join(LOCK_FILE), "{\"identifier\":\"bea").unwrap();
        let lifer = app("lifer", Some(std::process::id()), this_test());
        assert_eq!(claim(&dir, &lifer), Ok(()));
        assert_eq!(read::<FamilyApp>(&dir.join(LOCK_FILE)), Some(lifer));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_library_has_one_owner() {
        let library = scratch("owner");
        let lifer = app("app.lifer.desktop", None, this_test());
        let beaver = app("app.lifer.beaver", None, this_test());
        // The first app to open it owns it, and keeps opening it.
        assert_eq!(claim_library(&library, &lifer), Ok(()));
        assert_eq!(claim_library(&library, &lifer), Ok(()));
        assert_eq!(claim_library(&library, &beaver), Err(lifer.clone()));
        assert_eq!(read::<FamilyApp>(&library.join(OWNER_FILE)), Some(lifer));
        // A missing library folder is left missing.
        let gone = library.join("unplugged");
        assert_eq!(claim_library(&gone, &beaver), Ok(()));
        assert!(!gone.exists());
        let _ = std::fs::remove_dir_all(library);
    }

    #[test]
    fn a_handed_over_library_refuses_its_old_owner() {
        let app_data = scratch("handover").join("app.lifer.desktop");
        // An older install's library inside the app data folder is guarded the same way.
        let library = app_data.join("data");
        std::fs::create_dir_all(&library).unwrap();
        let lifer = app("app.lifer.desktop", None, this_test());
        let beaver = app("app.lifer.beaver", Some(42), this_test());
        assert_eq!(claim_library(&library, &lifer), Ok(()));
        hand_library_to(&library, &beaver).unwrap();
        let owner = FamilyApp {
            pid: None,
            program: None,
            ..beaver.clone()
        };
        assert_eq!(
            read::<FamilyApp>(&library.join(OWNER_FILE)),
            Some(owner.clone())
        );
        assert_eq!(claim_library(&library, &lifer), Err(owner));
        assert_eq!(claim_library(&library, &beaver), Ok(()));
        // An unplugged library can't be handed over, and isn't made.
        let gone = app_data.join("unplugged");
        assert!(hand_library_to(&gone, &beaver).is_err());
        assert!(!gone.exists());
        let _ = std::fs::remove_dir_all(app_data.parent().unwrap());
    }

    #[test]
    fn a_handover_marker_keeps_the_library_closed() {
        let app_data = scratch("moved");
        let library = app_data.join("data");
        std::fs::create_dir_all(&library).unwrap();
        let lifer = app("app.lifer.desktop", None, this_test());
        // Torn or whole, the marker refuses before the owner file is read or written.
        std::fs::write(app_data.join("handed-over.json"), "{\"to\":").unwrap();
        assert_eq!(
            check_owner_in(&app_data, &library, &lifer),
            Err(MOVED.into())
        );
        assert!(!library.join(OWNER_FILE).exists());
        // An unplugged library drive doesn't get past it either.
        let unplugged = app_data.join("Archive A");
        assert_eq!(
            check_owner_in(&app_data, &unplugged, &lifer),
            Err(MOVED.into())
        );
        // Without one, the check is today's.
        handover::clear(&app_data).unwrap();
        assert_eq!(check_owner_in(&app_data, &library, &lifer), Ok(()));
        assert!(library.join(OWNER_FILE).exists());
        let _ = std::fs::remove_dir_all(app_data);
    }

    #[test]
    fn program_names_match_across_platforms() {
        let exe = Path::new("/Applications/Beaver.app/Contents/MacOS/Beaver");
        assert!(same_program(
            "/Applications/Beaver.app/Contents/MacOS/Beaver\n",
            exe
        ));
        assert!(same_program(
            "lifer-desktop-ap",
            Path::new("/opt/lifer-desktop-app")
        ));
        assert!(same_program("/opt/LIFER", Path::new("/opt/Lifer")));
        // Lifer and Beaver run under their own names, so neither mistakes the other for itself.
        assert!(!same_program(
            "lifer-desktop",
            Path::new("/usr/bin/beaver-desktop")
        ));
        assert!(!same_program("", exe));
        assert!(!same_program("Lifer", exe));
    }
}
