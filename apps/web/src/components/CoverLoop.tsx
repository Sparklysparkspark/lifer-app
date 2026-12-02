import { useEffect, useRef, useState, type FocusEvent } from "react";
import { useTranslation } from "react-i18next";

// A video cover's loop on a card: the poster until the card is hovered or focused, then the loop,
// muted, from its start. The video loads only then, so a grid of 500 video covers fetches posters
// alone. With reduced motion nothing moves until the person presses play.

/** At most this many loops play at once; starting another pauses the oldest. */
export const MAX_PLAYING = 3;
const playing: HTMLVideoElement[] = [];

function claim(v: HTMLVideoElement) {
  if (!playing.includes(v)) playing.push(v);
  while (playing.length > MAX_PLAYING) playing.shift()!.pause();
}
function release(v: HTMLVideoElement) {
  const i = playing.indexOf(v);
  if (i >= 0) playing.splice(i, 1);
}

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

export const coverClipUrls = (key: string) => ({
  video: `/api/cover-clips/${key}/video`,
  poster: `/api/cover-clips/${key}/poster`,
});

/**
 * Wires a card to its loop: spread `hostProps` on the card's link, put `media` in its media box and
 * `overlay` over it (the play button, shown with reduced motion only).
 */
export function useCoverLoop(clipKey: string | null, alt: string) {
  const { t } = useTranslation();
  const [still] = useState(reducedMotion);
  // Hovered or focused (or, with reduced motion, play pressed): the video is mounted and plays.
  const [on, setOn] = useState(false);
  const [shown, setShown] = useState(false);
  const ref = useRef<HTMLVideoElement>(null);

  // Leaving unmounts the video, which stops it and frees its decoder.
  useEffect(() => {
    const v = ref.current;
    if (!on || !v) return;
    claim(v);
    v.muted = true;
    v.play().catch(() => setShown(false));
    return () => {
      release(v);
      setShown(false);
    };
  }, [on]);

  if (!clipKey) return null;
  const urls = coverClipUrls(clipKey);
  const hostProps = still
    ? {}
    : {
        onMouseEnter: () => setOn(true),
        onMouseLeave: () => setOn(false),
        onFocus: () => setOn(true),
        onBlur: (e: FocusEvent) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOn(false);
        },
      };
  const media = (
    <>
      {/* dead-thumb-ok: the whole card links to the species page. */}
      <img src={urls.poster} alt={alt} decoding="async" loading="lazy" className="h-full w-full object-cover" />
      {on && (
        <video
          ref={ref}
          src={urls.video}
          muted
          loop
          playsInline
          disablePictureInPicture
          aria-hidden
          onPlaying={() => setShown(true)}
          onPause={() => {
            setShown(false);
            if (still) setOn(false);
          }}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${shown ? "opacity-100" : "opacity-0"}`}
        />
      )}
    </>
  );
  const overlay = still ? (
    // raw-control: a round glyph over a photo, like the photo viewer's play badge.
    <button
      type="button"
      aria-label={on ? t("coverLoop.pause") : t("coverLoop.play")}
      aria-pressed={on}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOn((v) => !v);
      }}
      // design-token: a scrim over photos, dark in both themes.
      className="pointer-events-auto absolute bottom-1.5 right-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white shadow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="currentColor" aria-hidden>
        {on ? <path d="M4 3h3v10H4zM9 3h3v10H9z" /> : <path d="M5 3l8 5-8 5z" />}
      </svg>
    </button>
  ) : null;
  return { hostProps, media, overlay };
}
