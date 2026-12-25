// The moments due for one destination, in SQL, a page at a time by capture id so memory stays flat
// at any library size. Due: no ledger row, the moment changed since it was last checked
// (captures_all.updated_at, which moves on every edit and on showing another version), or, for a
// destination that places photos in albums, added to an album since then.
import type { Mode } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";
import { filesCaptureOf } from "../lib/versionFiles.js";
import { NOT_A_LINKED_VERSION } from "../captures/hidden.js";
import { albumMembers } from "../albums/routes.js";
import { tracksAlbums, type PublishDestination } from "./destination.js";

export const PAGE_SIZE = 500;

export interface LedgerRow {
  originalId: string;
  sourceSha256: string;
  sentSha1: string;
  metadataHash: string;
  remoteRef: string;
  albums: string[];
  sidecars: Record<string, string>;
}

export interface DueMoment {
  captureId: string;
  speciesId: string | null;
  regionId: string | null;
  takenAt: Date | null;
  /** Plain Lifer albums it's in, by name, sorted. */
  albums: string[];
  /** The shown non-RAW file; null for a RAW-only moment, which is counted and never sent. */
  original: {
    id: string;
    ref: string;
    volume_id: string | null;
    volume_relative_path: string | null;
    contentHash: string;
  } | null;
  ledger: LedgerRow | null;
}

/** The rule's modes that are on; every mode that's on when the rule names none. */
export function ruleModes(dest: PublishDestination, on: readonly Mode[]): Mode[] {
  return dest.rule.modes == null ? [...on] : on.filter((m) => dest.rule.modes!.includes(m));
}

/** Members of the rule's smart albums, whose membership is worked out rather than stored. */
export async function smartAlbumMembers(dest: PublishDestination, modes: Mode[]): Promise<string[]> {
  if (dest.rule.albumIds.length === 0) return [];
  const smart = await pool.query<{ id: string }>(
    `SELECT id FROM albums WHERE id = ANY($1::uuid[]) AND user_id = $2 AND rules IS NOT NULL`,
    [dest.rule.albumIds, dest.userId],
  );
  const ids = new Set<string>();
  for (const { id } of smart.rows) for (const r of await albumMembers(id, dest.userId, modes)) ids.add(r.capture_id);
  return [...ids];
}

/** One page of due moments after capture id `after`. `sendable` leaves RAW-only moments out. */
export async function selectDue(
  dest: PublishDestination,
  on: readonly Mode[],
  opts: { after?: string | null; limit?: number; sendable?: boolean; smartMembers?: string[] } = {},
): Promise<DueMoment[]> {
  const modes = ruleModes(dest, on);
  if (modes.length === 0) return [];
  const smartMembers = opts.smartMembers ?? (await smartAlbumMembers(dest, modes));
  const res = await pool.query<{
    id: string;
    species_id: string | null;
    region_id: string | null;
    taken_at: Date | null;
    albums: string[];
    original_id: string | null;
    ref: string | null;
    volume_id: string | null;
    volume_relative_path: string | null;
    content_hash: string | null;
    l_original_id: string | null;
    source_sha256: string;
    sent_sha1: string;
    metadata_hash: string;
    remote_ref: string;
    l_albums: string[];
    l_sidecars: Record<string, string>;
  }>(
    // The due ids first, with no LIMIT inside, so the planner hashes over the whole library once
    // instead of walking it in id order; only the page's rows are then looked at one by one.
    `WITH due AS MATERIALIZED (
       SELECT c.id FROM library_captures c
         LEFT JOIN publish_ledger l ON l.destination_id = $1 AND l.capture_id = c.id
        WHERE c.user_id = $2 AND c.domain = ANY($3::text[]) AND ${NOT_A_LINKED_VERSION}
          AND c.id > $4::uuid
          AND ($5::int IS NULL OR c.quality_rating >= $5)
          AND (cardinality($6::uuid[]) = 0
               OR EXISTS (SELECT 1 FROM album_captures ac WHERE ac.capture_id = c.id AND ac.album_id = ANY($6::uuid[]))
               OR c.id = ANY($7::uuid[]))
          AND (l.capture_id IS NULL OR c.updated_at > l.checked_at
               OR ($8 AND EXISTS (SELECT 1 FROM album_captures ac
                                   WHERE ac.capture_id = c.id AND ac.added_at > l.checked_at)))
          -- Photos only: a video or a sound recording is never published.
          AND EXISTS (SELECT 1 FROM originals o WHERE o.capture_id = c.id AND o.kind IN ('jpeg', 'raw'))
          -- A photo that came from Immich is never published, so nothing echoes back into it.
          AND NOT EXISTS (SELECT 1 FROM immich_assets ia WHERE ia.capture_id = c.id)
          AND (NOT $9 OR EXISTS (SELECT 1 FROM originals o WHERE o.capture_id = ${filesCaptureOf("c")}
                                  AND o.ref_type = 'path' AND o.kind = 'jpeg'))
     ), page AS (SELECT id FROM due ORDER BY id LIMIT $10)
     SELECT c.id, c.species_id, c.region_id, c.taken_at,
            ARRAY(SELECT a.name FROM album_captures ac JOIN albums a ON a.id = ac.album_id
                   WHERE ac.capture_id = c.id AND a.rules IS NULL ORDER BY a.name) AS albums,
            f.id AS original_id, f.ref, f.volume_id, f.volume_relative_path, f.content_hash,
            l.original_id AS l_original_id, l.source_sha256, l.sent_sha1, l.metadata_hash, l.remote_ref,
            l.albums AS l_albums, l.sidecars AS l_sidecars
       FROM page JOIN captures_all c ON c.id = page.id
       LEFT JOIN publish_ledger l ON l.destination_id = $1 AND l.capture_id = c.id
       -- The shown file, as album export picks it: the edit ('jpeg' covers HEIC, TIFF and the like).
       LEFT JOIN LATERAL (
         SELECT o.id, o.ref, o.volume_id, o.volume_relative_path, o.content_hash FROM originals o
          WHERE o.capture_id = ${filesCaptureOf("c")} AND o.ref_type = 'path' AND o.kind = 'jpeg'
          ORDER BY o.id LIMIT 1) f ON true
      ORDER BY c.id`,
    [
      dest.id,
      dest.userId,
      modes,
      opts.after ?? "00000000-0000-0000-0000-000000000000",
      dest.rule.minRating,
      dest.rule.albumIds,
      smartMembers,
      tracksAlbums(dest),
      opts.sendable === true,
      opts.limit ?? PAGE_SIZE,
    ],
  );
  return res.rows.map((r) => ({
    captureId: r.id,
    speciesId: r.species_id,
    regionId: r.region_id,
    takenAt: r.taken_at,
    albums: r.albums,
    original: r.original_id
      ? {
          id: r.original_id,
          ref: r.ref!,
          volume_id: r.volume_id,
          volume_relative_path: r.volume_relative_path,
          contentHash: r.content_hash!,
        }
      : null,
    ledger: r.l_original_id
      ? {
          originalId: r.l_original_id,
          sourceSha256: r.source_sha256,
          sentSha1: r.sent_sha1,
          metadataHash: r.metadata_hash,
          remoteRef: r.remote_ref,
          albums: r.l_albums,
          sidecars: r.l_sidecars,
        }
      : null,
  }));
}
