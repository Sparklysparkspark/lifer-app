// The SQL of video cover loops, free of imports so sync code can use it without loading config.

// A video cover nobody framed yet loops the crop dialog's default (defaultCoverClip in @lifer/shared).
const DEFAULT_START = `CASE WHEN p.duration_seconds < 2 THEN 0 ELSE 1 END`;
export const COVER_CLIP_START = `COALESCE(us.cover_clip_start, ${DEFAULT_START})`;
export const COVER_CLIP_END = `COALESCE(us.cover_clip_end, LEAST(p.duration_seconds, ${DEFAULT_START} + 4))`;

/** The key of the loop a mark wants, over user_species us and its cover photo p; null for none. */
export const COVER_CLIP_WANT = `CASE WHEN p.kind = 'video' THEN md5(concat_ws('|',
  us.species_id, us.cover_photo_id, ${COVER_CLIP_START}, ${COVER_CLIP_END}, us.card_crop_x, us.card_crop_y, us.card_crop_size, us.cover_clip_sound)) END`;

/** A card's video cover fields, over us, its cover photo p and coverClipJoin's ccr. */
export const COVER_CLIP_COLUMNS = `p.kind AS cover_kind, p.duration_seconds AS cover_duration, us.cover_clip_start,
  us.cover_clip_end, us.cover_clip_sound, CASE WHEN ccr.key = ${COVER_CLIP_WANT} THEN ccr.key END AS cover_clip_key`;
export const coverClipJoin = (userParam: string) =>
  `LEFT JOIN cover_clip_renders ccr ON ccr.user_id = ${userParam} AND ccr.species_id = s.id`;
