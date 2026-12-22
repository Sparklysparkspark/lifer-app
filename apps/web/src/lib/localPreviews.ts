// The desktop app's preview cache, for a server reached over a slow link: photo previews load
// from this computer (apps/desktop/src-tauri/src/preview_cache.rs) instead of the server. Only on
// the server's own page in the desktop app, only for the account whose key the app holds, and only
// for the copies the chosen size keeps. Anything the cache can't answer falls back to the server.
import type { TauriInvoke } from "./tauri";

type Size = "small" | "medium" | "large";
interface Config {
  base: string;
  userId: string;
  size: Size;
}

const KINDS: Record<Size, ReadonlySet<string>> = {
  small: new Set(["thumb"]),
  medium: new Set(["thumb", "medium", "card"]),
  large: new Set(["thumb", "medium", "card", "display"]),
};
// The cache's own addresses (BASE_URL in preview_cache.rs), the Windows form included.
const CACHED = /^(lifer-preview:\/\/localhost|http:\/\/lifer-preview\.localhost)\//;
const PREVIEW = /^\/api\/photos\/([0-9a-f-]{36})\/(thumb|medium|card|display)(?:\?(.*))?$/;

let config: Config | null = null;
let asked: { invoke: TauriInvoke | null; userId: string | null } = { invoke: null, userId: null };
// Server URLs whose cached copy failed: they go to the server from now on.
const failed = new Set<string>();
// Nothing has loaded through the cache yet: this many failures mean the window can't use it at all
// (one alone may just be a deleted photo).
const UNUSABLE_AFTER = 3;
let proven = false;
let failures = 0;

/** Tells the desktop app who is signed in (null when nobody is), and asks whether this page may use
 *  its preview cache for that account. */
export async function initLocalPreviews(invoke: TauriInvoke | null, userId: string | null): Promise<void> {
  const mine = (asked = { invoke, userId });
  config = null;
  if (!invoke) return;
  const next = (await invoke("preview_cache_config", { userId }).catch(() => null)) as Config | null;
  // A slow answer for an account the page has since left.
  if (asked !== mine) return;
  config = next && next.userId === userId ? next : null;
}

/** Asks again, after the preview size changed in Settings. */
export function refreshLocalPreviews(): Promise<void> {
  return initLocalPreviews(asked.invoke, asked.userId);
}

/** The cached copy's address for a photo preview URL, or the URL itself. */
export function previewSrc(url: string): string {
  if (!config || failed.has(url)) return url;
  const m = PREVIEW.exec(url);
  if (!m || !KINDS[config.size].has(m[2]!)) return url;
  const params = new URLSearchParams(m[3]);
  params.set("u", config.userId);
  return `${config.base}/${m[1]}/${m[2]}?${params}`;
}

/** Call from an image's error handler with the URL it was given (before previewSrc) and, where it
 *  has one, the src the image actually tried. True when that was the cache: retry, and previewSrc
 *  now returns the server's own URL. */
export function previewFailed(url: string, src = previewSrc(url)): boolean {
  if (!CACHED.test(src)) return false;
  failed.add(url);
  if (config && !proven && ++failures >= UNUSABLE_AFTER) config = null;
  return true;
}

/** Call from an image's load handler: the cache works in this window. */
export function previewLoaded(src: string): void {
  if (config && src.startsWith(config.base)) proven = true;
}

export function resetLocalPreviewsForTests(): void {
  config = null;
  asked = { invoke: null, userId: null };
  proven = false;
  failures = 0;
  failed.clear();
}
