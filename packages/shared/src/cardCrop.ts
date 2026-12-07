// A species card's crop is a square stored as percentages of the photo's width (migration 006).
// The smallest one allowed, drawn in the crop editor or picked around the detected animal:
// any tighter and a card shows too few pixels to tell what the animal is.
export const MIN_CARD_CROP_PERCENT = 8;

// A video cover loops a short stretch of the video: this long by default, never longer than the cap.
export const COVER_CLIP_DEFAULT_SECONDS = 4;
export const COVER_CLIP_MAX_SECONDS = 15;
export const COVER_CLIP_MIN_SECONDS = 1;

/** The loop a video cover starts with: from the poster frame (1 s in, the first on a short clip). */
export function defaultCoverClip(duration: number | null): { start: number; end: number } {
  if (duration == null || !(duration > 0)) return { start: 1, end: 1 + COVER_CLIP_DEFAULT_SECONDS };
  const start = duration < 2 ? 0 : 1;
  return { start, end: Math.min(duration, start + COVER_CLIP_DEFAULT_SECONDS) };
}
