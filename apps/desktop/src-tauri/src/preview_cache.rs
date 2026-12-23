// Previews of the connected server's photos kept on this computer, so a server reached over a slow
// link browses at local speed. The server's page loads them as lifer-preview://localhost/<photo>/
// <kind>?u=<account> (http://lifer-preview.localhost on Windows). Each request is answered from
// this cache, then from the mirror the library on this computer keeps (sync.rs), then from the
// server with the link's key, and stored. Files live under <cache>/<instance>/<key>/, so another
// server or account never shares them; dropping the link deletes its folder. See
// docs/plans/fast-loading-and-local-previews.md.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};
use tauri::http::{Request, Response, StatusCode, Uri};
use tauri::{AppHandle, Manager, UriSchemeResponder, WebviewWindow};

use crate::server_link::{self, ServerLink};
use crate::{app_data_dir, fsutil};

pub(crate) const SCHEME: &str = "lifer-preview";
#[cfg(windows)]
const BASE_URL: &str = "http://lifer-preview.localhost";
#[cfg(not(windows))]
const BASE_URL: &str = "lifer-preview://localhost";
const SETTINGS_FILE: &str = "preview-cache.json";
/// The limits Settings offers, in MB.
const LIMITS_MB: &[u64] = &[1000, 2000, 5000, 10_000, 20_000, 50_000];
const DEFAULT_LIMIT_MB: u64 = 5000;
const MB: u64 = 1_000_000;
/// A local copy is rechecked with the server at most this often, in the background.
const RECHECK_EVERY: Duration = Duration::from_secs(3600);
const MAX_RECHECKS: usize = 4;
/// How long a verified server address is reused before it's checked again.
const BASE_FOR: Duration = Duration::from_secs(600);
/// A shown file's last-used time is only rewritten when older than this, to spare the disk.
const TOUCH_AFTER: Duration = Duration::from_secs(3600);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Size {
    Small,
    Medium,
    Large,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Settings {
    pub size: Size,
    #[serde(rename = "limitMb")]
    pub limit_mb: u64,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            size: Size::Medium,
            limit_mb: DEFAULT_LIMIT_MB,
        }
    }
}

fn settings_path(app_data: &Path) -> PathBuf {
    app_data.join(SETTINGS_FILE)
}

pub(crate) fn read_settings(app_data: &Path) -> Settings {
    std::fs::read_to_string(settings_path(app_data))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn write_settings(app_data: &Path, settings: &Settings) -> Result<(), String> {
    let json = serde_json::to_string(settings).map_err(|e| e.to_string())?;
    fsutil::write_atomic(&settings_path(app_data), json.as_bytes(), None)
        .map_err(|e| format!("Couldn't save the preview settings: {e}"))
}

/// One preview request, checked.
#[derive(Debug, PartialEq)]
struct Wanted {
    photo_id: String,
    kind: &'static str,
    user: String,
    /// A card square's x, y, size and side.
    card: Option<(f64, f64, f64, u32)>,
}

fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.chars().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == '-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}

/// Safe as one folder name.
fn is_plain_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn parse(uri: &Uri) -> Option<Wanted> {
    let mut parts = uri.path().trim_start_matches('/').split('/');
    let photo_id = parts.next()?.to_ascii_lowercase();
    let kind = match parts.next()? {
        "thumb" => "thumb",
        "medium" => "medium",
        "display" => "display",
        "card" => "card",
        _ => return None,
    };
    if parts.next().is_some() || !is_uuid(&photo_id) {
        return None;
    }
    let query: HashMap<String, String> =
        url::form_urlencoded::parse(uri.query().unwrap_or("").as_bytes())
            .into_owned()
            .collect();
    let user = query.get("u")?.to_ascii_lowercase();
    if !is_uuid(&user) {
        return None;
    }
    let percent = |k: &str| {
        query
            .get(k)?
            .parse::<f64>()
            .ok()
            .filter(|v| (0.0..=100.0).contains(v))
    };
    let card = if kind == "card" {
        let side = match query.get("w") {
            Some(w) => w.parse::<u32>().ok().filter(|w| (64..=640).contains(w))?,
            None => 640,
        };
        let size = percent("size").filter(|s| *s > 0.0)?;
        Some((percent("x")?, percent("y")?, size, side))
    } else {
        None
    };
    Some(Wanted {
        photo_id,
        kind,
        user,
        card,
    })
}

/// Whether the chosen size keeps this kind of copy.
fn keeps(size: Size, kind: &str) -> bool {
    match kind {
        "thumb" => true,
        "medium" | "card" => size >= Size::Medium,
        "display" => size >= Size::Large,
        _ => false,
    }
}

/// The file's place under the link's folder; a crop is part of a card's name.
fn file_name(w: &Wanted) -> PathBuf {
    let name = match w.card {
        Some((x, y, size, side)) => format!("{}_{x}_{y}_{size}_{side}.webp", w.photo_id),
        None => format!("{}.webp", w.photo_id),
    };
    Path::new(w.kind).join(name)
}

fn upstream_path(w: &Wanted) -> String {
    let base = format!("/api/photos/{}/{}", w.photo_id, w.kind);
    match w.card {
        Some((x, y, size, side)) => format!("{base}?x={x}&y={y}&size={size}&w={side}"),
        None => base,
    }
}

static ROOT: OnceLock<PathBuf> = OnceLock::new();
static MIRROR: OnceLock<PathBuf> = OnceLock::new();
/// Bytes in the cache, once counted.
static USED: AtomicU64 = AtomicU64::new(0);
static COUNTED: AtomicBool = AtomicBool::new(false);
static COUNTING: AtomicBool = AtomicBool::new(false);
static EVICTING: AtomicBool = AtomicBool::new(false);
static CLEARING: AtomicBool = AtomicBool::new(false);
static RECHECKS: AtomicUsize = AtomicUsize::new(0);
static CHECKED: Mutex<Option<HashMap<PathBuf, Instant>>> = Mutex::new(None);
// Held while an address is verified, so a screenful of requests waits for one check.
static BASE: tokio::sync::Mutex<Option<(String, String, Instant)>> =
    tokio::sync::Mutex::const_new(None);
/// The account the server's page reports signed in, set only when it's the link's own.
static SIGNED_IN: Mutex<Option<String>> = Mutex::new(None);

/// Bumped by each account check, so a slow one can't sign in an account the page has since left.
static ASKED: AtomicU64 = AtomicU64::new(0);
/// Upstream fetches at once: requests a fast scroll left behind still run, and mustn't starve the rest.
static FETCHES: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(6);
/// Past this many, rechecked entries older than RECHECK_EVERY are dropped.
const CHECKED_MAX: usize = 10_000;

fn set_signed_in(user: Option<String>) {
    if let Ok(mut slot) = SIGNED_IN.lock() {
        *slot = user;
    }
}

/// Starts an account check: nobody is signed in until it finishes.
fn begin_sign_in() -> u64 {
    let asked = ASKED.fetch_add(1, Ordering::SeqCst) + 1;
    set_signed_in(None);
    asked
}

/// Signs `user` in, unless a later check has started since.
fn finish_sign_in(asked: u64, user: &str) {
    if let Ok(mut slot) = SIGNED_IN.lock() {
        if ASKED.load(Ordering::SeqCst) == asked {
            *slot = Some(user.to_string());
        }
    }
}

/// Whether the cache may answer for `user`: the page's account, and the link's.
fn may_serve(link: &ServerLink, user: &str) -> bool {
    let signed_in = SIGNED_IN.lock().ok().and_then(|s| s.clone());
    signed_in.as_deref() == Some(user) && link.user_id.as_deref() == Some(user)
}

/// Where the cache and the mirror live. Called once at startup.
pub(crate) fn init(app: &AppHandle) {
    if let Ok(dir) = app.path().app_cache_dir() {
        let _ = ROOT.set(dir.join("previews"));
    }
    let _ = MIRROR.set(app_data_dir(app).join("app-data"));
}

fn link_dir(root: &Path, link: &ServerLink) -> Option<PathBuf> {
    (is_plain_id(&link.instance_id) && is_plain_id(&link.key_id))
        .then(|| root.join(&link.instance_id).join(&link.key_id))
}

/// Deletes a dropped link's previews, in the background.
pub(crate) fn drop_link(link: &ServerLink) {
    set_signed_in(None);
    let Some(dir) = ROOT.get().and_then(|root| link_dir(root, link)) else {
        return;
    };
    std::thread::spawn(move || {
        let _ = std::fs::remove_dir_all(dir.parent().unwrap_or(&dir));
        recount();
    });
}

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            // The key goes only to the verified address, never on to a redirect.
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap_or_default()
    })
}

/// The link's server address the key may be sent to: the window's own server first.
async fn server_base(app: &AppHandle, link: &ServerLink) -> Option<String> {
    let mut slot = BASE.lock().await;
    if let Some((key, base, at)) = slot.clone() {
        if key == link.key_id && at.elapsed() < BASE_FOR {
            return Some(base);
        }
    }
    let shown = app
        .get_webview_window(crate::WINDOW_LABEL)
        .and_then(|w| w.url().ok())
        .map(|u| u.origin().ascii_serialization());
    let mut candidates: Vec<String> = shown.into_iter().collect();
    candidates.extend(link.urls.iter().cloned());
    for url in candidates {
        if !link
            .urls
            .iter()
            .any(|u| u.trim_end_matches('/') == url.trim_end_matches('/'))
        {
            continue;
        }
        if let Some(base) = server_link::trusted_base(link, &url).await {
            *slot = Some((link.key_id.clone(), base.clone(), Instant::now()));
            return Some(base);
        }
    }
    None
}

async fn forget_base() {
    *BASE.lock().await = None;
}

/// The account the link's key belongs to, asked of the server once and kept in the link.
async fn link_user(app: &AppHandle, link: &ServerLink) -> Option<String> {
    if let Some(user) = &link.user_id {
        return Some(user.clone());
    }
    let base = server_base(app, link).await?;
    let res = client()
        .get(format!("{base}/api/sync/link/user"))
        .header("x-api-key", &link.token)
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let body: serde_json::Value = res.json().await.ok()?;
    let user = body["userId"].as_str()?.to_ascii_lowercase();
    if !is_uuid(&user) {
        return None;
    }
    server_link::set_user(&app_data_dir(app), &link.key_id, &user);
    Some(user)
}

enum Fetched {
    /// The bytes, and whether they may be kept (a stand-in the server is still replacing may not).
    Fresh(Vec<u8>, bool),
    NotModified,
    Failed,
}

async fn fetch(
    app: &AppHandle,
    link: &ServerLink,
    w: &Wanted,
    since: Option<SystemTime>,
) -> Fetched {
    let Some(base) = server_base(app, link).await else {
        return Fetched::Failed;
    };
    let mut req = client()
        .get(format!("{base}{}", upstream_path(w)))
        .header("x-api-key", &link.token);
    if let Some(since) = since {
        req = req.header("if-modified-since", httpdate::fmt_http_date(since));
    }
    let Ok(_permit) = FETCHES.acquire().await else {
        return Fetched::Failed;
    };
    match req.send().await {
        Ok(res) if res.status() == reqwest::StatusCode::NOT_MODIFIED => Fetched::NotModified,
        Ok(res) if res.status().is_success() => {
            let keep = !res
                .headers()
                .get("cache-control")
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.contains("no-store"));
            match res.bytes().await {
                Ok(bytes) => Fetched::Fresh(bytes.to_vec(), keep),
                Err(_) => Fetched::Failed,
            }
        }
        Ok(_) => Fetched::Failed,
        Err(e) => {
            // Unreachable: the address may have changed (another network), so verify it again
            // next time. A slow answer says nothing about the address.
            if e.is_connect() {
                forget_base().await;
            }
            Fetched::Failed
        }
    }
}

fn respond(status: StatusCode, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .body(body)
        .unwrap_or_default()
}

/// A preview; one the server marked no-store (a stand-in while it re-renders) isn't cached either.
fn image(bytes: Vec<u8>, keep: bool) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", "image/webp")
        .header(
            "Cache-Control",
            if keep {
                "private, max-age=3600"
            } else {
                "no-store"
            },
        )
        .body(bytes)
        .unwrap_or_default()
}

/// Saves a fetched copy and keeps the cache within its limit.
fn store(app_data: &Path, path: &Path, bytes: &[u8]) {
    let old = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    if fsutil::write_replace(path, bytes).is_err() {
        return;
    }
    let used = USED.fetch_add(bytes.len() as u64, Ordering::SeqCst) + bytes.len() as u64;
    USED.fetch_sub(old.min(used), Ordering::SeqCst);
    if COUNTED.load(Ordering::SeqCst) && used > read_settings(app_data).limit_mb * MB {
        evict_in_background(app_data);
    } else {
        count_in_background();
    }
}

/// Marks a cache file as just shown, for eviction order.
fn touch(path: &Path) {
    let stale = std::fs::metadata(path)
        .and_then(|m| m.accessed())
        .map(|t| t.elapsed().unwrap_or_default() > TOUCH_AFTER)
        .unwrap_or(false);
    if stale {
        if let Ok(file) = std::fs::OpenOptions::new().write(true).open(path) {
            let _ = file.set_times(std::fs::FileTimes::new().set_accessed(SystemTime::now()));
        }
    }
}

/// Every file under `dir` with when it was last shown and its size.
fn files(dir: &Path, out: &mut Vec<(SystemTime, u64, PathBuf)>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            files(&entry.path(), out);
        } else {
            let at = meta
                .accessed()
                .or_else(|_| meta.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH);
            out.push((at, meta.len(), entry.path()));
        }
    }
}

/// Deletes the least recently shown files until at most `target` bytes are left; returns what's left.
fn evict(root: &Path, target: u64) -> u64 {
    let mut all = Vec::new();
    files(root, &mut all);
    let mut total: u64 = all.iter().map(|(_, len, _)| len).sum();
    if total <= target {
        return total;
    }
    all.sort_by_key(|(at, _, _)| *at);
    for (_, len, path) in all {
        if total <= target {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total -= len;
        }
    }
    total
}

fn recount() {
    if let Some(root) = ROOT.get() {
        let mut all = Vec::new();
        files(root, &mut all);
        USED.store(all.iter().map(|(_, len, _)| len).sum(), Ordering::SeqCst);
        COUNTED.store(true, Ordering::SeqCst);
    }
}

fn count_in_background() {
    if COUNTED.load(Ordering::SeqCst) || COUNTING.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| {
        recount();
        COUNTING.store(false, Ordering::SeqCst);
    });
}

fn evict_in_background(app_data: &Path) {
    let Some(root) = ROOT.get() else { return };
    if EVICTING.swap(true, Ordering::SeqCst) {
        return;
    }
    let limit = read_settings(app_data).limit_mb * MB;
    std::thread::spawn(move || {
        // Down to 90 percent, so the next few saves don't each start a pass.
        USED.store(evict(root, limit / 10 * 9), Ordering::SeqCst);
        EVICTING.store(false, Ordering::SeqCst);
    });
}

/// Rechecks a local copy with the server in the background, at most once an hour per file.
fn recheck_later(app: &AppHandle, link: ServerLink, w: Wanted, shown: PathBuf, cached: PathBuf) {
    {
        let Ok(mut checked) = CHECKED.lock() else {
            return;
        };
        let checked = checked.get_or_insert_with(HashMap::new);
        if checked
            .get(&cached)
            .is_some_and(|at| at.elapsed() < RECHECK_EVERY)
        {
            return;
        }
        // A busy moment (a grid's first screen): the rest wait for their next showing.
        if RECHECKS.fetch_add(1, Ordering::SeqCst) >= MAX_RECHECKS {
            RECHECKS.fetch_sub(1, Ordering::SeqCst);
            return;
        }
        if checked.len() >= CHECKED_MAX {
            checked.retain(|_, at| at.elapsed() < RECHECK_EVERY);
        }
        checked.insert(cached.clone(), Instant::now());
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let since = std::fs::metadata(&shown).and_then(|m| m.modified()).ok();
        if let Fetched::Fresh(bytes, true) = fetch(&app, &link, &w, since).await {
            store(&app_data_dir(&app), &cached, &bytes);
        }
        RECHECKS.fetch_sub(1, Ordering::SeqCst);
    });
}

/// Answers one lifer-preview:// request off the main thread.
pub(crate) fn handle(app: &AppHandle, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        responder.respond(serve(&app, request.uri()).await);
    });
}

async fn serve(app: &AppHandle, uri: &Uri) -> Response<Vec<u8>> {
    let Some(w) = parse(uri) else {
        return respond(StatusCode::BAD_REQUEST, Vec::new());
    };
    let app_data = app_data_dir(app);
    // Only while the link's own account is signed in: the key would fetch any photo of its owner.
    let Some(link) = server_link::read(&app_data).filter(|l| may_serve(l, &w.user)) else {
        return respond(StatusCode::FORBIDDEN, Vec::new());
    };
    if !keeps(read_settings(&app_data).size, w.kind) {
        return respond(StatusCode::NOT_FOUND, Vec::new());
    }
    let Some(dir) = ROOT.get().and_then(|root| link_dir(root, &link)) else {
        return respond(StatusCode::FORBIDDEN, Vec::new());
    };
    let cached = dir.join(file_name(&w));
    let mirrored = matches!(w.kind, "thumb" | "medium")
        .then(|| MIRROR.get())
        .flatten()
        .map(|m| m.join(w.kind).join(format!("{}.webp", w.photo_id)));
    let local = [Some(cached.clone()), mirrored]
        .into_iter()
        .flatten()
        .find_map(|p| std::fs::read(&p).ok().map(|bytes| (p, bytes)));
    if let Some((shown, bytes)) = local {
        if shown == cached {
            touch(&cached);
        }
        recheck_later(app, link, w, shown, cached);
        count_in_background();
        return image(bytes, true);
    }
    match fetch(app, &link, &w, None).await {
        Fetched::Fresh(bytes, keep) => {
            if keep {
                store(&app_data, &cached, &bytes);
            }
            image(bytes, keep)
        }
        _ => respond(StatusCode::BAD_GATEWAY, Vec::new()),
    }
}

#[derive(Serialize)]
pub(crate) struct Config {
    base: &'static str,
    #[serde(rename = "userId")]
    user_id: String,
    size: Size,
}

/// What the server's page needs to load previews from here, or None when it shouldn't. The page
/// calls it on every sign-in, sign-out and switch with the signed-in account (None when signed out).
#[tauri::command]
pub(crate) async fn preview_cache_config(
    window: WebviewWindow,
    app: AppHandle,
    user_id: Option<String>,
) -> Option<Config> {
    let asked = begin_sign_in();
    if !server_link::on_server_page(&window) {
        return None;
    }
    let app_data = app_data_dir(&app);
    let link = server_link::read(&app_data)?;
    let signed_in = user_id?.to_ascii_lowercase();
    let user_id = link_user(&app, &link).await.filter(|u| *u == signed_in)?;
    // Verified now, so the page's first screen of previews doesn't each wait on it.
    server_base(&app, &link).await?;
    count_in_background();
    finish_sign_in(asked, &user_id);
    Some(Config {
        base: BASE_URL,
        user_id,
        size: read_settings(&app_data).size,
    })
}

#[derive(Serialize)]
pub(crate) struct Status {
    #[serde(flatten)]
    settings: Settings,
    /// Null while it's still being counted.
    #[serde(rename = "usedBytes")]
    used_bytes: Option<u64>,
    clearing: bool,
    #[serde(rename = "limitsMb")]
    limits_mb: &'static [u64],
}

#[tauri::command]
pub(crate) fn preview_cache_status(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Status, String> {
    if !crate::security::is_trusted_sender(&window) {
        return Err("Not allowed from this page.".into());
    }
    count_in_background();
    Ok(Status {
        settings: read_settings(&app_data_dir(&app)),
        used_bytes: COUNTED
            .load(Ordering::SeqCst)
            .then(|| USED.load(Ordering::SeqCst)),
        clearing: CLEARING.load(Ordering::SeqCst),
        limits_mb: LIMITS_MB,
    })
}

#[tauri::command]
pub(crate) fn preview_cache_set(
    window: WebviewWindow,
    app: AppHandle,
    size: Option<Size>,
    limit_mb: Option<u64>,
) -> Result<(), String> {
    if !crate::security::is_trusted_sender(&window) {
        return Err("Not allowed from this page.".into());
    }
    if limit_mb.is_some_and(|l| !LIMITS_MB.contains(&l)) {
        return Err("Choose one of the listed sizes.".into());
    }
    let app_data = app_data_dir(&app);
    let mut settings = read_settings(&app_data);
    settings.size = size.unwrap_or(settings.size);
    settings.limit_mb = limit_mb.unwrap_or(settings.limit_mb);
    write_settings(&app_data, &settings)?;
    if USED.load(Ordering::SeqCst) > settings.limit_mb * MB {
        evict_in_background(&app_data);
    }
    Ok(())
}

/// Empties the cache in the background. The mirror stays: it's the library shown offline.
#[tauri::command]
pub(crate) fn preview_cache_clear(window: WebviewWindow) -> Result<(), String> {
    if !crate::security::is_trusted_sender(&window) {
        return Err("Not allowed from this page.".into());
    }
    let Some(root) = ROOT.get() else {
        return Ok(());
    };
    if CLEARING.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    std::thread::spawn(move || {
        let _ = std::fs::remove_dir_all(root);
        if let Ok(mut checked) = CHECKED.lock() {
            *checked = None;
        }
        recount();
        CLEARING.store(false, Ordering::SeqCst);
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0a1b2c3d-0000-4000-8000-00000000abcd";
    const USER: &str = "eeeeeeee-0000-4000-8000-000000000001";

    fn uri(s: &str) -> Uri {
        s.parse().unwrap()
    }

    #[test]
    fn requests_are_parsed_strictly() {
        let w = parse(&uri(&format!(
            "lifer-preview://localhost/{ID}/thumb?u={USER}&retry=1"
        )))
        .unwrap();
        assert_eq!(
            w,
            Wanted {
                photo_id: ID.into(),
                kind: "thumb",
                user: USER.into(),
                card: None
            }
        );
        // Windows' form of the same address.
        assert!(parse(&uri(&format!(
            "http://lifer-preview.localhost/{ID}/medium?u={USER}"
        )))
        .is_some());
        for bad in [
            format!("lifer-preview://localhost/{ID}/original?u={USER}"),
            format!("lifer-preview://localhost/{ID}/thumb"),
            format!("lifer-preview://localhost/{ID}/thumb?u=..%2F..%2Fetc"),
            format!("lifer-preview://localhost/..%2F{ID}/thumb?u={USER}"),
            format!("lifer-preview://localhost/{ID}/thumb/extra?u={USER}"),
            format!("lifer-preview://localhost/{ID}/card?u={USER}&x=1&y=2"),
            format!("lifer-preview://localhost/{ID}/card?u={USER}&x=1&y=2&size=0"),
            format!("lifer-preview://localhost/{ID}/card?u={USER}&x=1&y=2&size=3&w=9000"),
        ] {
            assert!(parse(&uri(&bad)).is_none(), "{bad}");
        }
    }

    #[test]
    fn a_card_crop_is_part_of_its_name_and_its_request() {
        let w = parse(&uri(&format!(
            "lifer-preview://localhost/{ID}/card?u={USER}&x=12.5&y=3&size=40&w=320"
        )))
        .unwrap();
        assert_eq!(
            file_name(&w),
            Path::new("card").join(format!("{ID}_12.5_3_40_320.webp"))
        );
        assert_eq!(
            upstream_path(&w),
            format!("/api/photos/{ID}/card?x=12.5&y=3&size=40&w=320")
        );
        let moved = parse(&uri(&format!(
            "lifer-preview://localhost/{ID}/card?u={USER}&x=13&y=3&size=40&w=320"
        )))
        .unwrap();
        assert_ne!(file_name(&w), file_name(&moved));
    }

    #[test]
    fn each_size_keeps_its_copies() {
        assert!(keeps(Size::Small, "thumb") && !keeps(Size::Small, "medium"));
        assert!(keeps(Size::Medium, "card") && !keeps(Size::Medium, "display"));
        assert!(keeps(Size::Large, "display"));
    }

    #[test]
    fn each_link_has_its_own_folder() {
        let root = Path::new("/cache");
        let link = |instance: &str, key: &str| ServerLink {
            instance_id: instance.into(),
            key_id: key.into(),
            token: "t".into(),
            link_secret: None,
            urls: vec![],
            user_id: None,
        };
        assert_eq!(
            link_dir(root, &link("a", "k1")),
            Some(root.join("a").join("k1"))
        );
        assert_ne!(
            link_dir(root, &link("a", "k1")),
            link_dir(root, &link("b", "k1"))
        );
        assert_eq!(link_dir(root, &link("../x", "k1")), None);
    }

    #[test]
    fn only_the_signed_in_link_owner_is_served() {
        let other = "eeeeeeee-0000-4000-8000-000000000002";
        let link = ServerLink {
            instance_id: "a".into(),
            key_id: "k".into(),
            token: "t".into(),
            link_secret: None,
            urls: vec![],
            user_id: Some(USER.into()),
        };
        set_signed_in(None);
        assert!(!may_serve(&link, USER), "nobody signed in");
        set_signed_in(Some(other.into()));
        assert!(
            !may_serve(&link, USER),
            "another account asking for the owner's photos"
        );
        assert!(!may_serve(&link, other));
        set_signed_in(Some(USER.into()));
        assert!(may_serve(&link, USER));
        drop_link(&link);
        assert!(
            !may_serve(&link, USER),
            "dropping the link signs the cache out"
        );
        // A slow check for the owner finishing after the page moved on to another account.
        let slow = begin_sign_in();
        let latest = begin_sign_in();
        finish_sign_in(slow, USER);
        assert!(!may_serve(&link, USER), "a stale check signs nobody in");
        finish_sign_in(latest, USER);
        assert!(may_serve(&link, USER));
    }

    #[test]
    fn only_an_unreachable_server_counts_as_a_connect_error() {
        // Accepts connections (the OS backlog) but never answers.
        let slow = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let closed_port = closed.local_addr().unwrap().port();
        drop(closed);
        let slow_url = format!("http://{}/", slow.local_addr().unwrap());
        tauri::async_runtime::block_on(async move {
            let client = reqwest::Client::builder()
                .timeout(Duration::from_millis(300))
                .build()
                .unwrap();
            let timed_out = client.get(slow_url).send().await.unwrap_err();
            assert!(timed_out.is_timeout() && !timed_out.is_connect());
            // Windows retries a refused connection for about 2 s before giving up, so wait longer here.
            let refused = reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .build()
                .unwrap()
                .get(format!("http://127.0.0.1:{closed_port}/"))
                .send()
                .await
                .unwrap_err();
            assert!(refused.is_connect());
        });
    }

    #[test]
    fn a_stand_in_is_not_cached_by_the_page() {
        let cache = |keep| image(vec![], keep).headers()["Cache-Control"].clone();
        assert_eq!(cache(false), "no-store");
        assert_eq!(cache(true), "private, max-age=3600");
    }

    #[test]
    fn eviction_drops_the_least_recently_shown_first() {
        let dir = std::env::temp_dir().join(format!("lifer-preview-evict-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let now = SystemTime::now();
        for (i, name) in ["old", "mid", "new"].iter().enumerate() {
            let path = dir.join("i").join("k").join("thumb").join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, [0u8; 100]).unwrap();
            let at = now - Duration::from_secs(3600 * (3 - i as u64));
            std::fs::OpenOptions::new()
                .write(true)
                .open(&path)
                .unwrap()
                .set_times(std::fs::FileTimes::new().set_accessed(at))
                .unwrap();
        }
        assert_eq!(evict(&dir, 1000), 300, "under the limit, nothing goes");
        assert_eq!(evict(&dir, 150), 100);
        let left: Vec<_> = std::fs::read_dir(dir.join("i/k/thumb"))
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(left, vec![std::ffi::OsString::from("new")]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_default_to_medium_and_five_gigabytes() {
        let dir =
            std::env::temp_dir().join(format!("lifer-preview-settings-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(read_settings(&dir), Settings::default());
        assert!(LIMITS_MB.contains(&Settings::default().limit_mb));
        let large = Settings {
            size: Size::Large,
            limit_mb: 1000,
        };
        write_settings(&dir, &large).unwrap();
        assert_eq!(read_settings(&dir), large);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
