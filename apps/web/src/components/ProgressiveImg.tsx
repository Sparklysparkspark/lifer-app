import { useEffect, useRef, useState, type CSSProperties } from "react";
import PhotoPlaceholder from "./PhotoPlaceholder";
import { previewFailed, previewLoaded, previewSrc } from "../lib/localPreviews";

// Grid photo: thumbnail first, then a sharper copy sized to the tile. Nothing loads until the tile
// is about a screen away, a tile scrolled past before its picture arrived drops the request, and
// the 1,024px "medium" copy is used before the full display image.
const THUMB_WIDTH = 400;
const MEDIUM_WIDTH = 1024;
const NEAR_VIEWPORT = "800px";
// Retries before the placeholder, since a busy or restarting server often fails one request.
const RETRY_DELAYS_MS = [2_000, 10_000];

function withRetry(src: string, attempt: number): string {
  if (attempt === 0) return src;
  return `${src}${src.includes("?") ? "&" : "?"}retry=${attempt}`;
}

// The sharpest copy each photo has shown, kept across mounts: returning to a grid draws cached
// photos at once instead of blank tiles waiting on the observer.
const shownSources = new Map<string, string>();

/** The sharpest copy of a photo already on screen somewhere, by its thumbnail URL. */
export function sharpestShown(thumbSrc: string): string {
  return shownSources.get(thumbSrc) ?? thumbSrc;
}

/** A thumbnail already in the browser's cache, fetched ahead by a grid: its tile draws at once too. */
export function markThumbCached(thumbSrc: string): void {
  if (!shownSources.has(thumbSrc)) shownSources.set(thumbSrc, thumbSrc);
}

function mediumSrcFor(thumbSrc: string): string | null {
  // Only your own photos (/api/photos/:id/thumb) have a medium copy; shared-album and reference
  // photos go straight from thumbnail to display.
  return /^\/api\/photos\/[^/]+\/thumb(\?.*)?$/.test(thumbSrc) ? thumbSrc.replace("/thumb", "/medium") : null;
}

export default function ProgressiveImg({
  thumbSrc,
  fullSrc = thumbSrc,
  alt,
  onClick,
  className,
  style,
}: {
  thumbSrc: string;
  /** The largest copy; a small thumbnail-only image (a list row's) leaves it out. */
  fullSrc?: string;
  alt: string;
  onClick?: () => void;
  className?: string;
  style?: CSSProperties;
}) {
  const imgRef = useRef<HTMLImageElement>(null);
  // Without IntersectionObserver there's no way to wait, so everything counts as near.
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined" || shownSources.has(thumbSrc));
  const [loadedSrc, setLoadedSrc] = useState(() => shownSources.get(thumbSrc) ?? thumbSrc);
  // A record pointing at a photo whose file has since moved or been deleted would otherwise show
  // the browser's broken-image icon; the placeholder reads as "nothing here" instead.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Set once the first picture is in: from then on the tile keeps it whether near or not.
  const [settled, setSettled] = useState(() => shownSources.has(thumbSrc));
  // Redraws after the desktop app's preview cache failed, to load from the server.
  const [, setFromServer] = useState(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (retryTimer.current) clearTimeout(retryTimer.current);
    },
    [],
  );

  useEffect(() => {
    // Observes the containing box: an unloaded or cropped image may never intersect by itself.
    const el = imgRef.current?.parentElement ?? imgRef.current;
    if (!el || settled || typeof IntersectionObserver === "undefined") return;
    // Leaving before the picture arrived clears the source, which cancels the request, so a fast
    // scroll doesn't queue up every tile it passed ahead of the ones it stops on.
    const observer = new IntersectionObserver((entries) => setNear(entries[entries.length - 1]!.isIntersecting), {
      rootMargin: NEAR_VIEWPORT,
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [settled]);

  // Unmounted (its row scrolled out of the grid's window) before the picture arrived: cancel it too.
  useEffect(() => {
    const el = imgRef.current;
    return () => {
      // Still in the page: a development remount, not a real one.
      if (el && !el.isConnected && !el.complete) el.removeAttribute("src");
    };
  }, []);

  // A new photo starts over from its thumbnail. Not scrolling in and out: a failed one stays failed.
  const sourceKey = `${thumbSrc}|${fullSrc}`;
  const [shownKey, setShownKey] = useState(sourceKey);
  if (shownKey !== sourceKey) {
    setShownKey(sourceKey);
    setFailed(false);
    setAttempt(0);
    setLoadedSrc(shownSources.get(thumbSrc) ?? thumbSrc);
    setSettled(shownSources.has(thumbSrc));
    // Settled stops the observer, so a photo already shown elsewhere draws at once even offscreen.
    if (shownSources.has(thumbSrc)) setNear(true);
  }

  useEffect(() => {
    if (!near) return;
    const el = imgRef.current;
    const shownWidth = (el?.getBoundingClientRect().width ?? 0) * (window.devicePixelRatio || 1);
    // The thumbnail is enough for a small tile (a little upscaling isn't visible).
    if (shownWidth > 0 && shownWidth <= THUMB_WIDTH * 1.25) return;
    const medium = mediumSrcFor(thumbSrc);
    const target = medium && (shownWidth === 0 || shownWidth <= MEDIUM_WIDTH * 1.15) ? medium : fullSrc;
    if (target === thumbSrc) return;
    const img = new Image();
    // Tiles still waiting for any picture go first.
    img.fetchPriority = "low";
    img.src = previewSrc(target);
    img.onload = () => setLoadedSrc(target);
    img.onerror = () => {
      if (previewFailed(target, img.src)) img.src = target;
    };
    return () => {
      // Dropping the source cancels the download, so fast scrolling doesn't queue up large images.
      img.onload = null;
      img.onerror = null;
      img.src = "";
    };
  }, [thumbSrc, fullSrc, near]);

  if (failed) return <PhotoPlaceholder className={className} />;

  return (
    <img
      ref={imgRef}
      // No src until the photo is near the screen, so a long grid doesn't download everything.
      src={near ? withRetry(previewSrc(loadedSrc), attempt) : undefined}
      alt={alt}
      onClick={onClick}
      decoding="async"
      // Placeholder tone behind the image so an unloaded grid still shows tiles.
      className={`bg-surface-muted ${className ?? ""}`}
      style={style}
      onLoad={(e) => {
        shownSources.set(thumbSrc, loadedSrc);
        previewLoaded(e.currentTarget.src);
        setSettled(true);
      }}
      onError={(e) => {
        if (previewFailed(loadedSrc, e.currentTarget.src)) return setFromServer((n) => n + 1);
        // A missing medium copy falls back to the display image rather than a placeholder.
        if (loadedSrc !== fullSrc && loadedSrc !== thumbSrc) setLoadedSrc(fullSrc);
        else if (attempt < RETRY_DELAYS_MS.length) {
          if (retryTimer.current) clearTimeout(retryTimer.current);
          retryTimer.current = setTimeout(() => setAttempt((a) => a + 1), RETRY_DELAYS_MS[attempt]);
        } else setFailed(true);
      }}
    />
  );
}
