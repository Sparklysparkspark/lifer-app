// Brings photos from the user's chosen Immich albums into Lifer by reference: the original stays in
// Immich, Lifer keeps the capture and its derivatives. Each asset is looked at once (immich_assets);
// a later sync reads only new assets, and unrecognized ones again when Immich's updated time moves.
// Unrecognized ones also wait in set_aside_files, so the user can pick their species in Settings,
// Library, and they're tried again when Lifer's matching or catalog improves (library/setAside.ts).
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import { pool } from "@lifer/core/db.js";
import { SINGLE_USER_MODE } from "@lifer/core/config.js";
import { ensureRoom } from "@lifer/core/lib/freeSpace.js";
import { log } from "@lifer/core/lib/log.js";
import { generateDerivatives } from "@lifer/core/uploads/image.js";
import { isRawFile } from "@lifer/core/uploads/formats.js";
import { createJob, type Job, type JobContext } from "../../lib/job.js";
import { SECRET_CONTEXT, SecretUnavailableError, secretBox, type SecretBox } from "../../lib/secretBox.js";
import { uploadTempDir } from "../../lib/uploadWorkDir.js";
import { markCollected } from "../../lib/userSpecies.js";
import { ensureDefaultCardCropLater } from "../../collection/defaultCardCrop.js";
import { proposeIdentificationForFile } from "../../captures/identification.js";
import { getAppliedCatalogVersion } from "../../species/catalogSeedUpdate.js";
import { catchUpPhotoBackfills } from "../../species/embeddingBackfill.js";
import { MATCHER_VERSION, groupByScientificName, matchSpeciesByKeywords } from "../../species/matchByKeywords.js";
import { matchSpeciesFromFilename } from "../../species/matchByFilename.js";
import { insertCapture } from "../../uploads/captureRows.js";
import { importModeFor, userModes } from "../../lib/modes.js";
import { suggestForNewVehicle, vehicleLook } from "../../vehicles/importing.js";
import { lookAtUnnamedPhoto } from "../../library/reimport.js";
import type { Mode } from "@lifer/shared";
import { derivativeFiles, removeFiles, uploadTempPath } from "../../uploads/common.js";
import {
  computeExifFingerprint,
  extractExif,
  extractKeywordsWithSidecar,
  extractLocationLabel,
  readExifTags,
} from "../../uploads/exif.js";
import { computeContentHash } from "../../uploads/fileFingerprint.js";
import { ImmichClient, ImmichError, type ImmichAsset } from "./client.js";

export interface ImmichLink {
  serverUrl: string;
  apiKey: string;
  serverVersion: string;
  albumIds: string[];
  writeTags: boolean;
  lastSyncAt: Date | null;
  lastError: string | null;
}

type Outcome = "imported" | "duplicate" | "unrecognized" | "skipped";

export interface SyncResult {
  imported: number;
  duplicates: number;
  unrecognized: number;
  skipped: number;
  failed: number;
  tagged: number;
}

export async function saveLink(
  userId: string,
  link: { serverUrl: string; apiKey: string; serverVersion: string },
  box: SecretBox = secretBox,
): Promise<void> {
  // A different server's albums mean nothing here, so they're cleared; the same server keeps them.
  await pool.query(
    `INSERT INTO immich_links (user_id, server_url, api_key, server_version) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id) DO UPDATE SET
       album_ids = CASE WHEN immich_links.server_url = EXCLUDED.server_url THEN immich_links.album_ids ELSE '{}' END,
       server_url = EXCLUDED.server_url, api_key = EXCLUDED.api_key,
       server_version = EXCLUDED.server_version, last_error = NULL, linked_at = now()`,
    [userId, link.serverUrl, box.encrypt(link.apiKey, SECRET_CONTEXT.immichApiKey), link.serverVersion],
  );
}

/** The user's link, or null when there's none or its key can't be decrypted (link again). */
export async function loadLink(userId: string, box: SecretBox = secretBox): Promise<ImmichLink | null> {
  const res = await pool.query<{
    server_url: string;
    api_key: string;
    server_version: string;
    album_ids: string[];
    write_tags: boolean;
    last_sync_at: Date | null;
    last_error: string | null;
  }>(`SELECT * FROM immich_links WHERE user_id = $1`, [userId]);
  const row = res.rows[0];
  if (!row) return null;
  try {
    return {
      serverUrl: row.server_url,
      apiKey: box.decrypt(row.api_key, SECRET_CONTEXT.immichApiKey),
      serverVersion: row.server_version,
      albumIds: row.album_ids,
      writeTags: row.write_tags,
      lastSyncAt: row.last_sync_at,
      lastError: row.last_error,
    };
  } catch (err) {
    if (!(err instanceof SecretUnavailableError)) throw err;
    log.warn("[immich] The stored Immich API key can't be decrypted (its key file is missing); link again");
    return null;
  }
}

const jobs = new Map<string, Job<SyncResult>>();

/** One sync job per user, so two people on a server can sync at once. */
export function syncJob(userId: string): Job<SyncResult> {
  let job = jobs.get(userId);
  if (!job) {
    job = createJob<SyncResult>(`immich-sync-${userId}`);
    jobs.set(userId, job);
  }
  return job;
}

// Albums chosen while a sync runs: synced again once it ends, so none waits for the next hour.
const again = new Set<string>();

/** Starts a sync for the user unless one is running, in which case another follows it. */
export function requestSync(userId: string): void {
  const job = syncJob(userId);
  if (!job.start((ctx) => runSync(userId, ctx))) {
    again.add(userId);
    return;
  }
  void job.settled().then(() => {
    if (again.delete(userId)) requestSync(userId);
  });
}

/** One sync for each linked user with albums chosen. An offline Immich only leaves its error on
 *  the link: nothing already brought in is hidden or removed. */
export async function syncAllLinked(): Promise<void> {
  const users = await pool.query<{ user_id: string }>(
    `SELECT user_id FROM immich_links WHERE cardinality(album_ids) > 0`,
  );
  for (const { user_id } of users.rows) if (!syncJob(user_id).status.running) requestSync(user_id);
}

const SYNC_EVERY_MS = 60 * 60 * 1000;

/** Syncs every linked Immich hourly, on a server only. */
export function startImmichSync(): void {
  if (SINGLE_USER_MODE) return;
  const tick = () => void syncAllLinked().catch((err: unknown) => log.warn({ err }, "[immich] scheduled sync failed"));
  setInterval(tick, SYNC_EVERY_MS).unref();
  tick();
}

export async function runSync(userId: string, ctx: JobContext<SyncResult>): Promise<SyncResult> {
  const link = await loadLink(userId);
  if (!link) throw new Error("Link an Immich server first.");
  const client = new ImmichClient(link.serverUrl, link.apiKey);
  const result: SyncResult = { imported: 0, duplicates: 0, unrecognized: 0, skipped: 0, failed: 0, tagged: 0 };
  try {
    ctx.update({ phase: "listing" });
    const assets = new Map<string, ImmichAsset>();
    for (const albumId of link.albumIds) {
      ctx.throwIfCancelled();
      for (const a of await client.albumAssets(albumId, ctx.signal)) assets.set(a.id, a);
    }
    const seen = await pool.query<{ immich_asset_id: string; immich_updated_at: Date; outcome: Outcome }>(
      `SELECT immich_asset_id, immich_updated_at, outcome FROM immich_assets WHERE user_id = $1`,
      [userId],
    );
    const known = new Map(seen.rows.map((r) => [r.immich_asset_id, r]));
    const todo = [...assets.values()].filter((a) => {
      const row = known.get(a.id);
      return !row || (row.outcome === "unrecognized" && row.immich_updated_at.getTime() !== Date.parse(a.updatedAt));
    });

    ctx.update({ phase: "importing", processed: 0, total: todo.length });
    for (const [i, asset] of todo.entries()) {
      ctx.throwIfCancelled();
      ctx.update({ currentItem: asset.originalFileName });
      try {
        const { outcome, captureId, contentHash } = await importAsset(userId, client, asset, ctx.signal);
        await recordAsset(userId, asset, outcome, captureId);
        if (outcome === "unrecognized" && contentHash) await setAside(userId, asset, contentHash);
        else await forgetSetAside(userId, asset.id);
        result[outcome === "duplicate" ? "duplicates" : outcome]++;
      } catch (err) {
        if (ctx.signal.aborted || (err as { code?: string }).code === "disk_full") throw err;
        result.failed++;
        log.warn({ assetId: asset.id, err: (err as Error).message }, "[immich] couldn't bring in an asset");
      }
      ctx.update({ processed: i + 1 });
    }
    if (link.writeTags) {
      ctx.update({ phase: "tagging", currentItem: null });
      result.tagged = await writeSpeciesTags(userId, client);
    }
    await pool.query(`UPDATE immich_links SET last_sync_at = now(), last_error = NULL WHERE user_id = $1`, [userId]);
  } catch (err) {
    if (!ctx.signal.aborted)
      await pool.query(`UPDATE immich_links SET last_error = $2 WHERE user_id = $1`, [userId, (err as Error).message]);
    throw err;
  } finally {
    if (result.imported > 0) catchUpPhotoBackfills();
  }
  return result;
}

async function recordAsset(userId: string, a: ImmichAsset, outcome: Outcome, captureId: string | null) {
  await pool.query(
    `INSERT INTO immich_assets (user_id, immich_asset_id, capture_id, immich_updated_at, checksum, outcome)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (user_id, immich_asset_id) DO UPDATE SET capture_id = EXCLUDED.capture_id,
       immich_updated_at = EXCLUDED.immich_updated_at, checksum = EXCLUDED.checksum, outcome = EXCLUDED.outcome`,
    [userId, a.id, captureId, a.updatedAt, a.checksum, outcome],
  );
}

async function setAside(userId: string, a: ImmichAsset, contentHash: string): Promise<void> {
  await forgetSetAside(userId, a.id);
  const catalog = await getAppliedCatalogVersion(pool);
  const insert = (label: string) =>
    pool.query(
      `INSERT INTO set_aside_files (user_id, path, root, content_hash, status, organize, foreign_folder, cull_option,
         matcher_version, catalog_version, immich_asset_id)
       VALUES ($1, $2, $3, $4, 'unrecognized', false, true, 'skip', $5, $6, $7)
       ON CONFLICT (user_id, path) DO NOTHING`,
      [userId, label, `immich:${userId}`, contentHash, MATCHER_VERSION, catalog, a.id],
    );
  // Shown as Immich/<file name>; two assets with one name tell apart by their id.
  const { name, ext } = path.parse(a.originalFileName);
  if ((await insert(`Immich/${a.originalFileName}`)).rowCount === 0)
    await insert(`Immich/${name} ${a.id.slice(0, 8)}${ext}`);
}

async function forgetSetAside(userId: string, assetId: string): Promise<void> {
  await pool.query(`DELETE FROM set_aside_files WHERE user_id = $1 AND immich_asset_id = $2`, [userId, assetId]);
}

/** Whether the user's Immich answers now: an unplugged drive's counterpart for set-aside retries. */
export async function immichReachable(userId: string): Promise<boolean> {
  const link = await loadLink(userId);
  if (!link) return false;
  return new ImmichClient(link.serverUrl, link.apiKey).version().then(
    () => true,
    () => false,
  );
}

export async function immichThumbnail(userId: string, assetId: string): Promise<{ type: string; body: Buffer } | null> {
  const link = await loadLink(userId);
  if (!link) return null;
  return new ImmichClient(link.serverUrl, link.apiKey).thumbnail(assetId).catch(() => null);
}

/** Tries a set-aside Immich photo again, as the species the user picked when given. "waiting"
 *  while Immich can't be reached; "gone" (and forgotten) once Immich no longer has it. */
export async function retryImmichAsset(
  userId: string,
  assetId: string,
  label: string,
  forcedSpeciesId: string | null,
  forcedMode: Exclude<Mode, "wildlife"> | null = null,
): Promise<"recovered" | "unrecognized" | "waiting" | "gone"> {
  const link = await loadLink(userId);
  if (!link) return "waiting";
  const client = new ImmichClient(link.serverUrl, link.apiKey);
  const file = await uploadTempPath(label);
  try {
    try {
      await client.downloadOriginal(assetId, file);
    } catch (err) {
      if (!(err instanceof ImmichError)) throw err;
      if (err.status === 404) {
        await forgetSetAside(userId, assetId);
        return "gone";
      }
      // Unreachable waits; any other answer is a real failure, tried again after the next change.
      if (err.status === null) return "waiting";
      throw err;
    }
    const contentHash = await computeContentHash(file);
    const existing = await pool.query<{ id: string }>(
      `SELECT id FROM captures_all WHERE user_id = $1 AND fingerprint = $2 LIMIT 1`,
      [userId, contentHash],
    );
    const captureId =
      existing.rows[0]?.id ??
      (await fileAsCapture(userId, file, path.basename(label), contentHash, forcedSpeciesId, forcedMode));
    if (!captureId) {
      // Not again until the matching or the catalog changes.
      await pool.query(
        `UPDATE set_aside_files SET matcher_version = $3, catalog_version = $4, last_tried_at = now()
          WHERE user_id = $1 AND immich_asset_id = $2`,
        [userId, assetId, MATCHER_VERSION, await getAppliedCatalogVersion(pool)],
      );
      return "unrecognized";
    }
    await pool.query(
      `UPDATE immich_assets SET outcome = $3, capture_id = $4 WHERE user_id = $1 AND immich_asset_id = $2`,
      [userId, assetId, existing.rows[0] ? "duplicate" : "imported", captureId],
    );
    await forgetSetAside(userId, assetId);
    return "recovered";
  } finally {
    await rm(file, { force: true });
  }
}

async function importAsset(
  userId: string,
  client: ImmichClient,
  asset: ImmichAsset,
  signal: AbortSignal,
): Promise<{ outcome: Outcome; captureId: string | null; contentHash?: string }> {
  // shortcut: videos and RAW originals are skipped; bring them in once Lifer reads RAW previews from Immich.
  if (asset.type !== "IMAGE" || asset.isTrashed) return { outcome: "skipped", captureId: null };

  // The same file in another album (Immich's checksum) or already in Lifer (its sha256).
  const twin = await pool.query<{ capture_id: string }>(
    `SELECT capture_id FROM immich_assets WHERE user_id = $1 AND checksum = $2 AND capture_id IS NOT NULL LIMIT 1`,
    [userId, asset.checksum],
  );
  if (twin.rows[0]) return { outcome: "duplicate", captureId: twin.rows[0].capture_id };

  await ensureRoom(uploadTempDir(), asset.exifInfo?.fileSizeInByte ?? 0);
  const file = await uploadTempPath(asset.originalFileName);
  try {
    await client.downloadOriginal(asset.id, file, signal);
    if (await isRawFile(file, asset.originalFileName)) return { outcome: "skipped", captureId: null };
    const contentHash = await computeContentHash(file);
    const existing = await pool.query<{ id: string }>(
      `SELECT id FROM captures_all WHERE user_id = $1 AND fingerprint = $2 LIMIT 1`,
      [userId, contentHash],
    );
    if (existing.rows[0]) return { outcome: "duplicate", captureId: existing.rows[0].id };
    const captureId = await fileAsCapture(userId, file, asset.originalFileName, contentHash);
    return captureId ? { outcome: "imported", captureId } : { outcome: "unrecognized", captureId: null, contentHash };
  } finally {
    await rm(file, { force: true });
  }
}

/** The library reimport's species matching (keywords, then file name, then a confident suggestion),
 *  or the species the user picked, and its rows, without an originals row: the original lives in
 *  Immich. With General on, a photo the reimport's check is sure has no wildlife (or any photo,
 *  with Wildlife off) comes in as General, as a folder import decides. Null when unrecognized. */
async function fileAsCapture(
  userId: string,
  file: string,
  fileName: string,
  contentHash: string,
  forcedSpeciesId: string | null = null,
  forcedMode: Exclude<Mode, "wildlife"> | null = null,
): Promise<string | null> {
  const tags = await readExifTags(file);
  const exif = await extractExif(file, tags);
  const keywords = forcedSpeciesId ? [] : await extractKeywordsWithSidecar(file, tags);
  // Vehicles on: the name and keywords, and the picture too when Wildlife is off.
  const look =
    forcedSpeciesId || (forcedMode && forcedMode !== "vehicles")
      ? null
      : await vehicleLook(userId, fileName, keywords, { image: { path: file }, key: contentHash });
  // Unsure answering General means Wildlife is off: no match could change it.
  let mode: Mode | null =
    forcedMode ?? (forcedSpeciesId ? null : await importModeFor(userId, { status: "unsure" }, look));
  let species: { id: string } | null = null;
  let filing: Awaited<ReturnType<typeof proposeIdentificationForFile>> = null;
  if (!mode) {
    let matches = forcedSpeciesId
      ? (
          await pool.query(`SELECT id, scientific_name, common_name, taxon_class, family FROM species WHERE id = $1`, [
            forcedSpeciesId,
          ])
        ).rows
      : [
          ...(await matchSpeciesByKeywords(pool, keywords)),
          ...(await matchSpeciesFromFilename(pool, path.basename(fileName, path.extname(fileName)))),
        ];
    if (matches.length === 0 && !forcedSpeciesId) {
      // The no-wildlife check only with General or Vehicles on, so a Wildlife-only sync is as it was.
      if (look || (await userModes(userId)).includes("general")) {
        const looked = await lookAtUnnamedPhoto(userId, file, tags, true, undefined, look);
        if (look && looked.vehicle) Object.assign(look, looked.vehicle);
        if (looked.leftOut || looked.vehicle)
          mode = await importModeFor(userId, looked.leftOut ?? { status: "unsure" }, look);
        if (looked.leftOut && !mode) return null;
        if (!mode) filing = looked.filing;
      } else filing = await proposeIdentificationForFile(userId, file, exif.lat, exif.lon, exif.takenAt);
      if (filing) {
        const res = await pool.query(
          `SELECT id, scientific_name, common_name, taxon_class, family FROM species WHERE id = $1`,
          [filing.speciesId],
        );
        matches = res.rows;
      }
    }
    if (!mode) {
      const byName = groupByScientificName(matches);
      // Two different species, or one name on several rows: left for the user, never guessed.
      if (byName.size !== 1) return null;
      const rows = [...byName.values()][0];
      if (rows.length !== 1) return null;
      species = rows[0];
      mode = "wildlife";
    }
  }

  const exifFingerprint = await computeExifFingerprint(file, tags);
  const photoId = randomUUID();
  const derivatives = await generateDerivatives(file, photoId).catch((err: unknown) => {
    removeFiles(derivativeFiles(photoId));
    throw err;
  });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const captureId = await insertCapture(client, {
      userId,
      speciesId: species?.id ?? null,
      mode,
      fingerprint: contentHash,
      exifFingerprint,
      exif,
      locationLabel: extractLocationLabel(tags),
      ...(filing && {
        regionId: filing.regionId,
        identificationState: "suggested" as const,
        suggestionPercent: filing.matchPercent,
      }),
    });
    await client.query(
      `INSERT INTO photos (id, capture_id, display_path, thumb_path, width, height) VALUES ($1,$2,$3,$4,$5,$6)`,
      [photoId, captureId, derivatives.displayPath, derivatives.thumbPath, derivatives.width, derivatives.height],
    );
    await client.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [photoId, captureId]);
    if (species) await markCollected(client, userId, species.id, photoId, exif.localTakenAt ?? exif.takenAt);
    await client.query("COMMIT");
    if (species) ensureDefaultCardCropLater(userId, species.id);
    if (mode === "vehicles" && look)
      await suggestForNewVehicle(captureId, look, { tags, keywords }).catch((err: unknown) =>
        log.warn({ err, captureId }, "Couldn't suggest what a vehicle photo shows"),
      );
    return captureId;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    removeFiles(derivativeFiles(photoId));
    throw err;
  } finally {
    client.release();
  }
}

/** Puts "Lifer/<species>" on each asset whose photo the user confirmed, and moves it when the
 *  species changes or the photo goes. Only tags under "Lifer/" are ever touched. Returns how many
 *  assets changed. */
export async function writeSpeciesTags(userId: string, client: ImmichClient): Promise<number> {
  const res = await pool.query<{ immich_asset_id: string; tagged_as: string | null; wanted: string | null }>(
    `SELECT a.immich_asset_id, a.tagged_as, 'Lifer/' || COALESCE(s.common_name, s.scientific_name) AS wanted
       FROM immich_assets a
       LEFT JOIN captures c ON c.id = a.capture_id AND c.identification_state = 'confirmed'
       LEFT JOIN species s ON s.id = c.species_id
      WHERE a.user_id = $1`,
    [userId],
  );
  const changed = res.rows.filter((r) => r.tagged_as !== r.wanted);
  if (changed.length === 0) return 0;

  const group = (pick: (r: (typeof changed)[number]) => string | null) => {
    const by = new Map<string, string[]>();
    for (const r of changed) {
      const tag = pick(r);
      if (!tag) continue;
      const list = by.get(tag);
      if (list) list.push(r.immich_asset_id);
      else by.set(tag, [r.immich_asset_id]);
    }
    return by;
  };
  const remove = group((r) => r.tagged_as);
  if (remove.size > 0) {
    const ids = new Map((await client.tags()).map((t) => [t.value, t.id]));
    for (const [value, assetIds] of remove) {
      const id = ids.get(value);
      // Already removed in Immich: nothing left to undo.
      if (id) await client.untagAssets(id, assetIds);
    }
  }
  const add = group((r) => r.wanted);
  if (add.size > 0) {
    const ids = new Map((await client.upsertTags([...add.keys()])).map((t) => [t.value, t.id]));
    for (const [value, assetIds] of add) {
      const id = ids.get(value);
      if (id) await client.tagAssets(id, assetIds);
    }
  }
  await pool.query(
    `UPDATE immich_assets a SET tagged_as = v.wanted
       FROM unnest($2::text[], $3::text[]) AS v(asset_id, wanted)
      WHERE a.user_id = $1 AND a.immich_asset_id = v.asset_id`,
    [userId, changed.map((r) => r.immich_asset_id), changed.map((r) => r.wanted)],
  );
  return changed.length;
}
