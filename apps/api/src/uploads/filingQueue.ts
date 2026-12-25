// Files waiting for a drive: held in the library drive's holding folder because their rule's drive
// wasn't connected, or a copy owed to a "copy to every drive" drive. A poll notices a waiting
// drive appear and moves or copies its files onto it, one at a time: each is copied and verified
// (size and hash), recorded, and only then removed from where it waited, so an unplugged drive or
// a crash leaves every file either moved and recorded or still waiting. A copy follows its file
// when that moves, and goes once its file is purged for good. New files for a library folder on
// another drive wait on this computer (managedFolders.ts LOCAL_HOLD_DIR) and move in the same way.
import { existsSync } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { PoolClient } from "pg";
import { Type } from "typebox";
import { filingRuleFor, FILING_KINDS, type FilingKind, type Mode } from "@lifer/shared";
import { pool, withTransaction } from "@lifer/core/db.js";
import { DATA_DIR, LEGACY_ORIGINALS_DIR, ORIGINALS_DIR } from "@lifer/core/config.js";
import { libraryUnreachable } from "@lifer/core/lib/libraryFolder.js";
import { isWithin } from "@lifer/core/lib/pathContainment.js";
import { DiskFullError } from "@lifer/core/lib/freeSpace.js";
import { log } from "@lifer/core/lib/log.js";
import { uniqueDestination } from "@lifer/core/lib/safeFs.js";
import { copyVerified, hashFile } from "@lifer/core/lib/verifiedCopy.js";
import { requireAuth } from "../auth/session.js";
import { createJob, describeError, runningJobNames, type JobContext } from "../lib/job.js";
import { removeEmptyDirsUpward } from "../lib/fsCleanup.js";
import {
  isSameEntry,
  linkOrCopyOriginal,
  moveOriginal,
  moveToSystemTrash,
  removeOriginal,
} from "../lib/originalsWrite.js";
import { Nullable, Ok, Uuid, jobStatusFields, replies, withSchemas } from "../lib/schema.js";
import { getUserFileSettings } from "../lib/userFileSettings.js";
import {
  isReadableDir,
  resolveChosenVolumeDestination,
  resolveOriginalPath,
  type ChosenVolumeDestination,
} from "../storageVolumes/resolve.js";
import { captureTimeFromTags, imageDataHash, metadataGoesInFile, readExifTags } from "./exif.js";
import {
  HOLD_DIR,
  LOCAL_HOLD_DIR,
  isHeld,
  isHeldLocally,
  locateManagedOriginal,
  filingFolder,
  ruleBaseOn,
  ruleIsDated,
  subfolderFor,
  subjectOf,
  substituteDrive,
  tripFolderSql,
} from "./managedFolders.js";
import type { PendingTransfer } from "./managedFolders.js";
import { existingSidecars, findOnDisk, moveSidecars, sidecarFor, unsharedSidecars } from "./sidecarNames.js";
import { trashDeferredSources } from "./sourceTrash.js";
import { appName } from "../lib/appBuild.js";

type Queryable = Pick<PoolClient, "query">;

/** Queues what a file's rule still owes drives that weren't connected (managedFolders.ts
 *  filingTarget), in the transaction that saves the file's row. A copy already made isn't owed. */
export async function queueTransfers(
  db: Queryable,
  userId: string,
  originalId: string,
  transfers: PendingTransfer[],
): Promise<void> {
  for (const t of transfers)
    await db.query(
      `INSERT INTO filing_queue (user_id, original_id, volume_id, folder, action, filing_kind)
       SELECT $1, $2, $3, $4, $5, $6
        WHERE NOT EXISTS (SELECT 1 FROM original_copies WHERE original_id = $2 AND volume_id = $3)
       ON CONFLICT (original_id, COALESCE(volume_id::text, folder)) DO NOTHING`,
      [userId, originalId, t.volumeId, t.folder, t.action, t.kind],
    );
  if (transfers.length > 0) nudgeFilingQueue();
}

interface QueueRow {
  id: string;
  user_id: string;
  original_id: string;
  volume_id: string | null;
  folder: string | null;
  action: "move" | "copy";
  filing_kind: FilingKind;
}

interface Target {
  /** A connected drive, or null for a folder on this computer. */
  volume: ChosenVolumeDestination | null;
  label: string;
  base: string;
}

/** The mode the row's file is filed by; an unmatched RAW (no capture) is Wildlife's. */
async function modeOf(row: QueueRow): Promise<Mode> {
  const res = await pool.query<{ domain: Mode | null }>(
    `SELECT c.domain FROM originals o LEFT JOIN captures_all c ON c.id = o.capture_id WHERE o.id = $1`,
    [row.original_id],
  );
  return res.rows[0]?.domain ?? "wildlife";
}

/** Where a waiting row's files go now, or null while its drive or folder isn't there. */
async function targetFor(row: QueueRow): Promise<Target | null> {
  if (row.folder) {
    // Waits, without the blocking checks below (realpath included), while the library folder isn't answering.
    if (libraryUnreachable() && isWithin(path.resolve(DATA_DIR), path.resolve(row.folder))) return null;
    // Queued while the drive was unplugged at startup, before its "Lifer Photos" folder could be seen.
    const base = row.folder === DATA_DIR && isReadableDir(LEGACY_ORIGINALS_DIR) ? LEGACY_ORIGINALS_DIR : row.folder;
    return isReadableDir(base) ? { volume: null, label: path.basename(base), base } : null;
  }
  const dest = await resolveChosenVolumeDestination(row.user_id, row.volume_id!);
  if (!dest) return null;
  const label = await pool.query<{ label: string }>(`SELECT label FROM storage_volumes WHERE id = $1`, [row.volume_id]);
  // The rule's folder on that drive while the rule still lists it; else its "Lifer Originals".
  const rule = filingRuleFor((await getUserFileSettings(row.user_id, await modeOf(row))).rules, row.filing_kind);
  const volume = rule.volumeIds.includes(row.volume_id!) ? ruleBaseOn(rule, dest) : dest;
  return { volume, label: label.rows[0]?.label ?? "", base: volume.baseDir };
}

const sameFile = async (a: string, b: string) =>
  (await stat(a)).size === (await stat(b)).size && (await hashFile(a)) === (await hashFile(b));

/** `copy` is an earlier, unrecorded copy of `from`: no original points at it and its picture is
 *  the same, only its tags differ. */
async function staleCopyOf(from: string, copy: string): Promise<boolean> {
  if ((await pool.query(`SELECT 1 FROM originals WHERE ref = $1`, [copy])).rows.length > 0) return false;
  const [a, b] = await Promise.all([imageDataHash(from).catch(() => null), imageDataHash(copy).catch(() => null)]);
  return a !== null && a === b;
}

/** Moves or copies one waiting file onto its drive. Throws to leave it waiting. */
async function transferOne(row: QueueRow, target: Target): Promise<void> {
  const res = await pool.query<{
    ref: string;
    managed: boolean;
    kind: string;
    volume_id: string | null;
    volume_relative_path: string | null;
    species_id: string | null;
    taken_at: Date | null;
    location_label: string | null;
    region_id: string | null;
    trip_id: string | null;
    trip_destination: string | null;
    domain: Mode | null;
    camera_model: string | null;
    capture_id: string | null;
  }>(
    `SELECT o.ref, o.managed, o.kind, o.volume_id, o.volume_relative_path, COALESCE(c.species_id, o.species_id) AS species_id,
            o.capture_id,
            c.taken_at, c.location_label, c.region_id, c.trip_id, ${tripFolderSql("t", "c.domain")} AS trip_destination,
            c.domain, c.camera_model
       FROM originals o LEFT JOIN captures_all c ON c.id = o.capture_id LEFT JOIN trips t ON t.id = c.trip_id
      WHERE o.id = $1`,
    [row.original_id],
  );
  const o = res.rows[0];
  if (!o) return; // deleted meanwhile; its row went with it
  // Handed back to the user's own folder (an undone import): no longer Lifer's to move.
  if (!o.managed) {
    await pool.query(`DELETE FROM filing_queue WHERE id = $1`, [row.id]);
    return;
  }
  const resolved = await resolveOriginalPath(o);
  if (!resolved.path) throw new Error(`Its file is on ${resolved.volumeLabel ?? "a drive"}, which isn't connected`);
  const from = resolved.path;
  if (!existsSync(from)) throw new Error(`The file isn't where ${appName()} saved it`);
  const mode = o.domain ?? "wildlife";
  const subject = subjectOf(mode, o.species_id, o.capture_id);
  if (!subject) throw new Error("The file has no species to file it under");
  // The file itself is on that drive now: no copy is owed there.
  if (row.action === "copy" && row.volume_id === o.volume_id) {
    await pool.query(`DELETE FROM filing_queue WHERE id = $1`, [row.id]);
    return;
  }
  const settings = await getUserFileSettings(row.user_id, mode);
  const dated = ruleIsDated(filingRuleFor(settings.rules, row.filing_kind));
  const folder = await filingFolder(
    row.user_id,
    subject,
    target.base,
    {
      subfolder: subfolderFor(o.kind),
      takenAt: o.taken_at,
      wallClock: dated ? (captureTimeFromTags(await readExifTags(from).catch(() => ({})))?.wallClock ?? null) : null,
      locationLabel: o.location_label,
      regionId: o.region_id,
      tripId: o.trip_id,
      camera: o.camera_model,
      cameraJpeg: row.filing_kind === "cameraJpeg",
    },
    settings,
  );
  const name = path.basename(from);
  const planned = path.join(folder, name);
  if (row.action === "copy") {
    if (!target.volume) throw new Error("A copy needs a drive");
    // The copy sits where its file sits under its root: the matching place on this drive.
    const at = await locateManagedOriginal(row.user_id, o, [], settings);
    const sub = at?.root && !at.tripRoot ? path.relative(at.root, from) : null;
    await placeCopy(row, target.volume, from, sub ? path.join(target.base, sub) : planned);
    return;
  }
  // Already where its rule files it (a refile that changed nothing, or only letter case or Unicode
  // form on a filesystem that ignores them): adopting it would remove its only copy.
  if (path.resolve(planned) === path.resolve(from) || (existsSync(planned) && (await isSameEntry(from, planned)))) {
    await pool.query(`DELETE FROM filing_queue WHERE id = $1`, [row.id]);
    return;
  }
  await mkdir(folder, { recursive: true });
  // A run cut short after copying but before recording leaves the very same file there: adopt it.
  const adopt = existsSync(planned) && (await sameFile(from, planned));
  // Its keywords changed since: that copy is this photo's own and nobody's file, so it's replaced.
  if (!adopt && existsSync(planned) && (await staleCopyOf(from, planned))) await removeOriginal(planned);
  const dest = adopt ? planned : await uniqueDestination(folder, name);
  const where = (file: string) =>
    target.volume
      ? { volumeId: target.volume.volumeId, rel: file.slice(target.volume.mountPath.length) }
      : { volumeId: null, rel: null };
  const { volumeId, rel } = where(dest);

  const commit = async () => {
    await withTransaction(async (client) => {
      // Only while the row still points where this run read it: a concurrent move wins.
      const moved = await client.query(
        `UPDATE originals SET ref = $1, volume_id = $2, volume_relative_path = $3
          WHERE id = $4 AND ref = $5`,
        [dest, volumeId, rel, row.original_id, o.ref],
      );
      if (moved.rowCount === 0) throw new Error("The file moved while it was being copied");
      await client.query(`DELETE FROM filing_queue WHERE id = $1`, [row.id]);
    });
  };
  if (adopt) {
    await commit();
    await removeOriginal(from).catch((err: unknown) => log.warn({ err, ref: from }, "[filing-queue] Old copy left"));
  } else await moveOriginal(from, dest, commit);
  await moveSidecars(from, dest, metadataGoesInFile(from), async (sidecar, to) => {
    await linkOrCopyOriginal(sidecar, to);
    await removeOriginal(sidecar);
  }).catch((err: unknown) => log.warn({ err, ref: from }, "[filing-queue] Couldn't move a sidecar"));
  if (isHeld(from))
    await removeEmptyDirsUpward(path.dirname(from), isHeldLocally(from) ? LOCAL_HOLD_DIR : HOLD_DIR).catch(() => {});
  // Refiled within its root: the folders it left are tidied up to that root.
  else if (isWithin(target.base, from)) await removeEmptyDirsUpward(path.dirname(from), target.base).catch(() => {});
  await followCopies(pool, [row.original_id]);
}

/** Puts the copy of `from` owed to `volume` at `want`: its earlier copy there is moved (a rename on
 *  that drive), else a new one is made and verified. Recorded before anything is removed, and the
 *  copy's sidecars are refreshed from the file's. */
async function placeCopy(row: QueueRow, volume: ChosenVolumeDestination, from: string, want: string): Promise<void> {
  const had = (
    await pool.query<{ volume_relative_path: string; content_hash: string }>(
      `SELECT volume_relative_path, content_hash FROM original_copies WHERE original_id = $1 AND volume_id = $2`,
      [row.original_id, volume.volumeId],
    )
  ).rows[0];
  const old = had ? `${volume.mountPath}${had.volume_relative_path}` : null;
  const record = (file: string, hash: string) =>
    withTransaction(async (client) => {
      await client.query(
        `INSERT INTO original_copies (original_id, volume_id, volume_relative_path, content_hash)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (original_id, volume_id) DO UPDATE SET volume_relative_path = $3, content_hash = $4`,
        [row.original_id, volume.volumeId, file.slice(volume.mountPath.length), hash],
      );
      await client.query(`DELETE FROM filing_queue WHERE id = $1`, [row.id]);
    });
  await mkdir(path.dirname(want), { recursive: true });
  let dest = want;
  if (old && existsSync(old)) {
    if (path.resolve(old) === path.resolve(want)) await record(old, had!.content_hash);
    else {
      dest = existsSync(want) ? await uniqueDestination(path.dirname(want), path.basename(want)) : want;
      await moveOriginal(old, dest, () => record(dest, had!.content_hash));
      await moveSidecars(old, dest, metadataGoesInFile(old), (sidecar, to) => moveOriginal(sidecar, to)).catch(
        (err: unknown) => log.warn({ err, ref: old }, "[filing-queue] Couldn't move a copy's sidecar"),
      );
      await removeEmptyDirsUpward(path.dirname(old), volume.mountPath).catch(() => {});
    }
  } else {
    // A run cut short after copying but before recording leaves the very same file there: adopt it.
    const adopt = existsSync(want) && (await sameFile(from, want));
    dest = adopt ? want : await uniqueDestination(path.dirname(want), path.basename(want));
    const hash = adopt ? await hashFile(dest) : (await copyVerified(from, dest)).sha256;
    try {
      await record(dest, hash);
    } catch (err) {
      if (!adopt) await removeOriginal(dest).catch(() => {});
      throw err;
    }
  }
  await copySidecars(from, dest).catch((err: unknown) =>
    log.warn({ err, ref: dest }, "[filing-queue] Couldn't copy a sidecar to a copy"),
  );
}

/** The file's sidecars beside its copy, replacing older ones there (the file's are current). */
async function copySidecars(from: string, copy: string): Promise<void> {
  for (const sidecar of await existingSidecars(from, metadataGoesInFile(from))) {
    const dest = sidecarFor(copy, sidecar, from);
    const there = await findOnDisk(dest);
    if (there && (await sameFile(sidecar, there))) continue;
    if (there) await removeOriginal(there);
    await copyVerified(sidecar, dest);
  }
}

/** After their files moved: each copy on another drive follows to the matching place there, now or
 *  once that drive is connected. */
export async function followCopies(db: Queryable, originalIds: string[]): Promise<void> {
  if (originalIds.length === 0) return;
  const res = await db.query(
    `INSERT INTO filing_queue (user_id, original_id, volume_id, action, filing_kind)
     SELECT o.user_id, o.id, c.volume_id, 'copy',
            CASE WHEN o.kind = 'jpeg' AND o.camera_original
                      AND EXISTS (SELECT 1 FROM originals r WHERE r.capture_id = o.capture_id AND r.kind = 'raw')
                 THEN 'cameraJpeg' WHEN o.kind = 'jpeg' THEN 'edit' ELSE o.kind END
       FROM original_copies c JOIN originals o ON o.id = c.original_id
      WHERE c.original_id = ANY($1::uuid[]) AND c.volume_id IS DISTINCT FROM o.volume_id
     ON CONFLICT (original_id, COALESCE(volume_id::text, folder)) DO NOTHING`,
    [originalIds],
  );
  if (res.rowCount) nudgeFilingQueue();
}

/** Owes the removal of these originals' copies, once their files are gone for good (a purge).
 *  Read before their rows go: original_copies goes with them. */
export async function copiesOf(db: Queryable, originalIds: string[]) {
  if (originalIds.length === 0) return [];
  return (
    await db.query<{
      original_id: string;
      user_id: string;
      volume_id: string;
      volume_relative_path: string;
      content_hash: string;
    }>(
      `SELECT c.original_id, o.user_id, c.volume_id, c.volume_relative_path, c.content_hash
         FROM original_copies c JOIN originals o ON o.id = c.original_id WHERE c.original_id = ANY($1::uuid[])`,
      [originalIds],
    )
  ).rows;
}

export async function queueCopyRemovals(
  db: Queryable,
  copies: Awaited<ReturnType<typeof copiesOf>>,
  toTrash: boolean,
): Promise<void> {
  for (const c of copies)
    await db.query(
      `INSERT INTO copy_removals (user_id, volume_id, volume_relative_path, content_hash, to_trash)
       VALUES ($1, $2, $3, $4, $5)`,
      [c.user_id, c.volume_id, c.volume_relative_path, c.content_hash, toTrash],
    );
  if (copies.length > 0) nudgeFilingQueue();
}

/** Removes owed copies on connected drives. One whose content changed since Lifer copied it isn't
 *  Lifer's copy any more, so it stays. */
async function removeOwedCopies(): Promise<void> {
  const rows = (
    await pool.query<{
      id: string;
      user_id: string;
      volume_id: string;
      volume_relative_path: string;
      content_hash: string;
      to_trash: boolean;
    }>(
      `SELECT id, user_id, volume_id, volume_relative_path, content_hash, to_trash FROM copy_removals ORDER BY created_at`,
    )
  ).rows;
  const mounts = new Map<string, string | null>();
  for (const r of rows) {
    if (!mounts.has(r.volume_id))
      mounts.set(r.volume_id, (await resolveChosenVolumeDestination(r.user_id, r.volume_id))?.mountPath ?? null);
    const mount = mounts.get(r.volume_id);
    if (!mount) continue;
    const file = `${mount}${r.volume_relative_path}`;
    try {
      if (existsSync(file)) {
        if ((await hashFile(file)) !== r.content_hash)
          log.warn({ file }, "[filing-queue] A copy changed since Lifer made it, so it stays");
        else {
          const gone = [file, ...(await unsharedSidecars(file, metadataGoesInFile(file)))];
          if (r.to_trash) await moveToSystemTrash(gone);
          else for (const f of gone) await removeOriginal(f);
          await removeEmptyDirsUpward(path.dirname(file), mount).catch(() => {});
        }
      }
      await pool.query(`DELETE FROM copy_removals WHERE id = $1`, [r.id]);
    } catch (err) {
      // Unplugged mid-way, or the Trash refused: tried again on the next pass.
      log.warn({ err, file }, "[filing-queue] Couldn't remove a copy");
    }
  }
}

interface QueueExtra {
  /** The drive files are going to now. */
  label: string | null;
  moved: number;
  failed: number;
}

export const filingQueueJob = createJob<QueueExtra, QueueExtra>("filing-queue", { label: null, moved: 0, failed: 0 });

/** One pass: every waiting file whose drive is connected now, drive by drive. `all` includes files
 *  still waiting out a retry after a failure. */
async function runQueue(ctx: JobContext<QueueExtra, QueueExtra>, all = false): Promise<QueueExtra> {
  const rows = (
    await pool.query<QueueRow>(
      `SELECT id, user_id, original_id, volume_id, folder, action, filing_kind FROM filing_queue
        WHERE $1 OR retry_at IS NULL OR retry_at <= now() ORDER BY created_at, id`,
      [all],
    )
  ).rows;
  const groups = new Map<string, QueueRow[]>();
  for (const r of rows) {
    const key = `${r.user_id}:${r.volume_id ?? r.folder}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const totals = { label: null as string | null, moved: 0, failed: 0 };
  let processed = 0;
  const ready: Array<{ rows: QueueRow[]; target: Target }> = [];
  for (const g of groups.values()) {
    const target = await targetFor(g[0]);
    if (target) ready.push({ rows: g, target });
  }
  ctx.update({ phase: "moving", total: ready.reduce((n, g) => n + g.rows.length, 0), processed: 0 });
  outer: for (const { rows: group, target } of ready) {
    // Saving new files into the library shows as its own line in the tray, with no toast.
    const label = [ORIGINALS_DIR, LEGACY_ORIGINALS_DIR].includes(target.base) ? null : target.label;
    totals.label = label;
    for (const row of group) {
      ctx.throwIfCancelled();
      // A library move that started meanwhile copies the folder this would write into.
      if (PAUSE_JOBS.some((name) => runningJobNames.has(name))) break outer;
      ctx.update({ label, currentItem: null });
      try {
        await transferOne(row, target);
        totals.moved++;
        await pool.query(`UPDATE filing_queue SET last_error = NULL, attempts = 0, retry_at = NULL WHERE id = $1`, [
          row.id,
        ]);
      } catch (err) {
        totals.failed++;
        const message = err instanceof DiskFullError ? `${target.label} is full` : describeError(err);
        log.warn({ err, original: row.original_id }, "[filing-queue] A file couldn't reach its drive");
        const unplugged = !(await targetFor(row));
        // Waits 1, 2, 4... up to 60 minutes before the next try. An unplugged drive is tried as soon
        // as it's back, and a file mid-write (a new import's keywords) on the next pass.
        const soon = unplugged || (err as { code?: string }).code === "source_changed";
        await pool.query(
          `UPDATE filing_queue SET last_error = $1,
                  attempts = attempts + CASE WHEN $3 THEN 0 ELSE 1 END,
                  retry_at = CASE WHEN $3 THEN retry_at ELSE now() + make_interval(mins => least(power(2, attempts), 60)::int) END
            WHERE id = $2`,
          [message, row.id, soon],
        );
        // A full or unplugged drive fails every file after this one the same way.
        if (err instanceof DiskFullError || unplugged) break;
      }
      ctx.update({ processed: ++processed, moved: totals.moved, failed: totals.failed });
    }
  }
  await trashDeferredSources().catch((err: unknown) => log.warn({ err }, "[filing-queue] Trashing sources failed"));
  return totals;
}

// A library move or reorganize rewrites paths under the queue's feet, so it waits for them.
const PAUSE_JOBS = ["storage-move", "reorganize-originals", "refile-originals"];
const POLL_MS = 15_000;

const shotStem = (name: string) => (name.indexOf(".") > 0 ? name.slice(0, name.indexOf(".")) : name);

/** Files left on this computer that no original points at (a move cut short after it was
 *  recorded, a spare kept because it kept changing) go to the Trash once a day old. A held
 *  photo's sidecars share its name up to the first dot, so they stay with it. */
export async function sweepLocalHold(maxAgeMs = 24 * 60 * 60_000): Promise<void> {
  if (!existsSync(LOCAL_HOLD_DIR)) return;
  const refs = await pool.query<{ ref: string }>(`SELECT ref FROM originals WHERE starts_with(ref, $1)`, [
    localHoldPrefix(),
  ]);
  const keyOf = (file: string) => path.join(path.dirname(file), shotStem(path.basename(file)));
  const held = new Set(refs.rows.map((r) => keyOf(r.ref)));
  const orphans: string[] = [];
  for (const rel of await readdir(LOCAL_HOLD_DIR, { recursive: true })) {
    const file = path.join(LOCAL_HOLD_DIR, rel);
    if (held.has(keyOf(file))) continue;
    const s = await stat(file).catch(() => null);
    // ctime: a rename into this folder sets it, where a camera file keeps its old modification time.
    if (s?.isFile() && Date.now() - s.ctimeMs >= maxAgeMs) orphans.push(file);
  }
  if (orphans.length === 0) return;
  log.warn(
    { files: orphans.slice(0, 20) },
    `[filing-queue] ${orphans.length} file(s) left on this computer went to the Trash`,
  );
  await moveToSystemTrash(orphans);
  for (const dir of new Set(orphans.map((f) => path.dirname(f))))
    await removeEmptyDirsUpward(dir, LOCAL_HOLD_DIR).catch(() => {});
}

/** Starts a pass when a waiting file's drive is connected. */
let removing = false;
let lastSweep = 0;
async function tick(): Promise<void> {
  if (filingQueueJob.status.running || PAUSE_JOBS.some((name) => runningJobNames.has(name))) return;
  if (!removing) {
    removing = true;
    void removeOwedCopies()
      .then(trashDeferredSources)
      .then(() => {
        if (Date.now() - lastSweep < 60 * 60_000) return;
        lastSweep = Date.now();
        return sweepLocalHold();
      })
      .catch((err: unknown) => log.warn({ err }, "[filing-queue] Removing copies failed"))
      .finally(() => (removing = false));
  }
  const targets = await pool.query<QueueRow>(
    `SELECT DISTINCT ON (user_id, COALESCE(volume_id::text, folder)) id, user_id, original_id, volume_id, folder, action, filing_kind
       FROM filing_queue WHERE retry_at IS NULL OR retry_at <= now()`,
  );
  for (const row of targets.rows) {
    if (await targetFor(row)) {
      filingQueueJob.start(runQueue);
      return;
    }
  }
}

let nudge: NodeJS.Timeout | null = null;
/** Looks again shortly: new files were queued, or a drive may have just been connected. */
export function nudgeFilingQueue(): void {
  if (nudge) return;
  nudge = setTimeout(() => {
    nudge = null;
    tick().catch((err: unknown) => log.warn({ err }, "[filing-queue] check failed"));
  }, 1500);
  nudge.unref?.();
}

/** One pass now, waiting for it: for tests and callers that need the files placed. */
export async function processFilingQueue(): Promise<void> {
  // A pass already running may have read the queue before the caller's change, so this runs its own.
  while (!filingQueueJob.start((ctx) => runQueue(ctx, true))) await filingQueueJob.settled();
  await filingQueueJob.settled();
  await removeOwedCopies();
}

export function startFilingQueue(): void {
  setInterval(
    () => void tick().catch((err: unknown) => log.warn({ err }, "[filing-queue] check failed")),
    POLL_MS,
  ).unref();
  nudgeFilingQueue();
}

// A file on this computer on its way to a library folder on another drive.
const SAVING_TO_LIBRARY = `starts_with(o.ref, $2)`;
const localHoldPrefix = () => LOCAL_HOLD_DIR + path.sep;

/** New files still on their way into the library folder on another drive, whether they wait for
 *  that drive, and why the latest of them that failed couldn't go (a retry mid-write isn't one). */
export async function savingToLibrary(
  userId: string,
): Promise<{ saving: number; savingWaits: boolean; savingError: string | null }> {
  const res = await pool.query<{ n: number; error: string | null }>(
    `SELECT count(*)::int AS n,
            (array_agg(q.last_error ORDER BY q.retry_at DESC) FILTER (WHERE q.attempts > 0 AND q.last_error IS NOT NULL))[1] AS error
       FROM filing_queue q JOIN originals o ON o.id = q.original_id
      WHERE q.user_id = $1 AND q.action = 'move' AND ${SAVING_TO_LIBRARY}`,
    [userId, localHoldPrefix()],
  );
  const { n, error } = res.rows[0];
  if (n === 0) return { saving: 0, savingWaits: false, savingError: null };
  const waits = libraryUnreachable() || !isReadableDir(ORIGINALS_DIR);
  return { saving: n, savingWaits: waits, savingError: waits ? null : error };
}

/** What waits for each drive or folder, for the Activity tray. Files on their way into the
 *  library are counted apart (savingToLibrary): a missing library has its own banner. */
export async function waitingFiles(userId: string) {
  const res = await pool.query<{
    volume_id: string | null;
    folder: string | null;
    label: string | null;
    kinds: FilingKind[];
    moves: number;
    copies: number;
    failed: number;
    last_error: string | null;
    newest: Date;
  }>(
    `SELECT q.volume_id, q.folder, sv.label, array_agg(DISTINCT q.filing_kind) AS kinds,
            count(*) FILTER (WHERE q.action = 'move')::int AS moves,
            count(*) FILTER (WHERE q.action = 'copy')::int AS copies,
            count(*) FILTER (WHERE q.last_error IS NOT NULL)::int AS failed,
            (array_agg(q.last_error) FILTER (WHERE q.last_error IS NOT NULL))[1] AS last_error,
            max(q.created_at) AS newest
       FROM filing_queue q LEFT JOIN storage_volumes sv ON sv.id = q.volume_id
       JOIN originals o ON o.id = q.original_id
      WHERE q.user_id = $1 AND NOT ${SAVING_TO_LIBRARY}
      GROUP BY q.volume_id, q.folder, sv.label
      ORDER BY sv.label NULLS LAST, q.folder`,
    [userId, localHoldPrefix()],
  );
  const out = [];
  for (const r of res.rows) {
    const connected = r.folder
      ? isReadableDir(r.folder)
      : !!(await resolveChosenVolumeDestination(userId, r.volume_id!));
    out.push({
      volumeId: r.volume_id,
      folder: r.folder,
      label: r.label ?? path.basename(r.folder ?? ""),
      connected,
      kinds: r.kinds,
      moves: r.moves,
      copies: r.copies,
      failed: r.failed,
      lastError: r.last_error,
      newest: r.newest.toISOString(),
      // Queued this recently: part of the import going on now.
      recent: Date.now() - r.newest.getTime() < 15 * 60 * 1000,
    });
  }
  return out;
}

const Waiting = Type.Object({
  volumeId: Nullable(Uuid()),
  folder: Nullable(Type.String()),
  label: Type.String(),
  connected: Type.Boolean(),
  kinds: Type.Array(Type.Enum([...FILING_KINDS])),
  moves: Type.Integer({ description: "Files held in the library until the drive is connected" }),
  copies: Type.Integer({ description: "Copies owed to a copy-to-every-drive drive" }),
  failed: Type.Integer(),
  lastError: Nullable(Type.String()),
  newest: Type.String({ format: "date-time", description: "When the latest of them was queued" }),
  recent: Type.Boolean({ description: "Some were queued in the last 15 minutes, by the import going on now" }),
});

export async function filingQueueRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.get(
    "/filing/queue",
    {
      preValidation: requireAuth,
      schema: {
        response: replies(
          Type.Object({
            ...jobStatusFields(
              Type.Object({ label: Nullable(Type.String()), moved: Type.Integer(), failed: Type.Integer() }),
            ),
            label: Nullable(Type.String()),
            moved: Type.Integer(),
            failed: Type.Integer(),
            waiting: Type.Array(Waiting),
            saving: Type.Integer({ description: "New files on their way into a library folder on another drive" }),
            savingWaits: Type.Boolean({ description: "They wait for the library folder's drive to be connected" }),
            savingError: Nullable(
              Type.String({ description: "Why saving them into the library keeps failing; null while it isn't" }),
            ),
          }),
        ),
      },
    },
    async (request) => {
      // A look at the drives on every poll, so a drive plugged in is noticed within seconds.
      nudgeFilingQueue();
      const userId = request.user!.id;
      return { ...filingQueueJob.status, waiting: await waitingFiles(userId), ...(await savingToLibrary(userId)) };
    },
  );

  // "Use another drive this time": files waiting for `from` go to `to` now, and so do this
  // import's next ones while `from` is missing.
  app.post(
    "/filing/queue/redirect",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object({ from: Uuid(), to: Uuid() }, { additionalProperties: false }),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { from, to } = request.body;
      const known = await pool.query(
        `SELECT 1 FROM storage_volumes WHERE id = $1 AND (user_id = $2 OR kind = 'root') AND removed_at IS NULL`,
        [to, userId],
      );
      if (known.rows.length === 0) return reply.code(400).send({ error: "Unknown drive" });
      await substituteDrive(userId, from, to);
      await pool.query(
        `UPDATE filing_queue q SET volume_id = $3, last_error = NULL
          WHERE q.user_id = $1 AND q.volume_id = $2 AND q.action = 'move'
            AND NOT EXISTS (SELECT 1 FROM filing_queue o WHERE o.original_id = q.original_id AND o.volume_id = $3)`,
        [userId, from, to],
      );
      nudgeFilingQueue();
      return { ok: true };
    },
  );
}
