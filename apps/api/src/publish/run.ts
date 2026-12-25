// Publish runs: one background job per destination sends what select.ts finds due, one file at a
// time, and writes the ledger as each send succeeds, so a cancel or a crash never leaves a ledger
// row without a send and the next run carries on. Nothing queues on disk: the ledger diff is the
// queue. A dry run (the first send, and Preview) renders and asks the destination what it has, then
// only counts.
import path from "node:path";
import { MODES, type Mode, type PublishCounts } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";
import { log } from "@lifer/core/lib/log.js";
import { createJob, describeError, JobCancelledError, type Job, type JobContext } from "../lib/job.js";
import { publishAvailable } from "../lib/appBuild.js";
import { userModes } from "../lib/modes.js";
import { getFileWriteSettings } from "../settings/fileWriteSettings.js";
import type { FileWriteSettings } from "../uploads/sidecarNames.js";
import { resolveOriginalPaths } from "../storageVolumes/resolve.js";
import { stripPlans } from "../albums/export.js";
import {
  adapterFor,
  toDestination,
  tracksAlbums,
  type PublishAdapter,
  type PublishDestination,
  type PublishItem,
  type PublishState,
} from "./destination.js";
import { PAGE_SIZE, selectDue, smartAlbumMembers, ruleModes, type DueMoment } from "./select.js";
import { momentMetadata, renderMoment, type MomentMetadata, type Rendered } from "./render.js";

export interface PublishResult {
  state: PublishState;
  reason: string | null;
  counts: PublishCounts;
}

interface PublishExtra {
  destinationId: string | null;
  dryRun: boolean;
  counts: PublishCounts;
}

const emptyCounts = (): PublishCounts => ({
  toSend: 0,
  alreadyThere: 0,
  noEdit: 0,
  sensitive: 0,
  waiting: 0,
  sent: 0,
  failed: 0,
});

// Rendered copies held at once while asking the destination what it already has: bounded so the
// temp folder never holds more than a handful of full-size files.
const BATCH = 20;

const jobs = new Map<string, Job<PublishResult, PublishExtra>>();

export function publishJob(destinationId: string): Job<PublishResult, PublishExtra> {
  let job = jobs.get(destinationId);
  if (!job) {
    job = createJob<PublishResult, PublishExtra>(`publish-${destinationId}`, {
      destinationId: null,
      dryRun: false,
      counts: emptyCounts(),
    });
    jobs.set(destinationId, job);
  }
  return job;
}

/** Forgets a removed destination's job once it has stopped. */
export function dropPublishJob(destinationId: string): void {
  if (!jobs.get(destinationId)?.status.running) jobs.delete(destinationId);
}

// Destinations changed while their run was going: run again once it ends.
const again = new Set<string>();

/** Starts a run (or a dry run) unless one is going; a real run asked for meanwhile follows it. */
export function requestPublish(dest: PublishDestination, opts: { dryRun?: boolean; adapter?: PublishAdapter } = {}) {
  const dryRun = opts.dryRun === true || dest.confirmedAt == null;
  const job = publishJob(dest.id);
  const started = job.start((ctx) => runPublish(dest, ctx, { dryRun, adapter: opts.adapter }), {
    destinationId: dest.id,
    dryRun,
  });
  if (!started) {
    if (!dryRun) again.add(dest.id);
    return false;
  }
  void job.settled().then(async () => {
    if (!again.delete(dest.id)) return;
    const fresh = await pool.query(`SELECT * FROM publish_destinations WHERE id = $1`, [dest.id]);
    const next = fresh.rows[0] ? toDestination(fresh.rows[0]) : null;
    if (next && !next.paused && next.confirmedAt) requestPublish(next);
  });
  return true;
}

async function record(dest: PublishDestination, result: PublishResult): Promise<void> {
  await pool.query(
    `UPDATE publish_destinations SET last_run_at = now(), last_state = $2, last_reason = $3, last_counts = $4
      WHERE id = $1`,
    [dest.id, result.state, result.reason, JSON.stringify(result.counts)],
  );
}

async function writeLedger(
  dest: PublishDestination,
  m: DueMoment,
  meta: MomentMetadata,
  sha1: string,
  remoteRef: string,
  albums: string[],
  sidecars: Record<string, string>,
  checkedAt: Date,
) {
  await pool.query(
    `INSERT INTO publish_ledger (destination_id, capture_id, original_id, source_sha256, sent_sha1, metadata_hash,
                                 remote_ref, albums, sidecars, sent_at, checked_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now(), $10)
     ON CONFLICT (destination_id, capture_id) DO UPDATE SET
       original_id = EXCLUDED.original_id, source_sha256 = EXCLUDED.source_sha256, sent_sha1 = EXCLUDED.sent_sha1,
       metadata_hash = EXCLUDED.metadata_hash, remote_ref = EXCLUDED.remote_ref, albums = EXCLUDED.albums,
       sidecars = EXCLUDED.sidecars, sent_at = now(), checked_at = EXCLUDED.checked_at`,
    [
      dest.id,
      m.captureId,
      m.original!.id,
      m.original!.contentHash,
      sha1,
      meta.hash,
      remoteRef,
      albums,
      JSON.stringify(sidecars),
      checkedAt,
    ],
  );
}

/** Plain words for what stopped a run. */
function failureMessage(err: unknown): string {
  if ((err as NodeJS.ErrnoException)?.code === "ENOSPC")
    return "The disk is full, so the copy to send couldn't be made. Free some space and publishing carries on.";
  return describeError(err);
}

interface Pending {
  moment: DueMoment;
  meta: MomentMetadata;
  source: string;
}

export async function runPublish(
  dest: PublishDestination,
  ctx: JobContext<PublishResult, PublishExtra>,
  opts: { dryRun: boolean; adapter?: PublishAdapter },
): Promise<PublishResult> {
  const counts = emptyCounts();
  const { dryRun } = opts;
  const finish = async (state: PublishState, reason: string | null) => {
    const result = { state, reason, counts };
    // A dry run only leaves its counts: the destination's state is what the last real run did.
    if (dryRun && state !== "waiting")
      await pool.query(`UPDATE publish_destinations SET last_counts = $2 WHERE id = $1`, [
        dest.id,
        JSON.stringify(counts),
      ]);
    else await record(dest, result);
    return result;
  };
  try {
    const on = await userModes(dest.userId);
    if (!publishAvailable(on)) return await finish("idle", null);
    const adapter = opts.adapter ?? adapterFor(dest);
    ctx.update({ phase: "checking", counts });
    const reach = await adapter.reachable(ctx.signal);
    if (!reach.ok) return await finish("waiting", reach.reason);

    const settings = await getFileWriteSettings(dest.userId);
    const smartMembers = await smartAlbumMembers(dest, ruleModes(dest, on));
    ctx.update({ phase: dryRun ? "counting" : "sending", processed: 0 });
    let after: string | null = null;
    for (;;) {
      ctx.throwIfCancelled();
      const checkedAt = new Date((await pool.query<{ now: Date }>(`SELECT now()`)).rows[0].now);
      const page = await selectDue(dest, on, { after, smartMembers });
      if (page.length === 0) break;
      after = page[page.length - 1].captureId;
      await publishPage(dest, adapter, page, settings, checkedAt, ctx, dryRun, counts);
      if (page.length < PAGE_SIZE) break;
    }
    if (counts.waiting > 0)
      return await finish("waiting", "Some photos are on a drive that isn't connected; they go once it is.");
    return await finish(dryRun ? "idle" : "sent", null);
  } catch (err) {
    if (err instanceof JobCancelledError || ctx.signal.aborted) {
      await finish("idle", null).catch(() => {});
      throw err;
    }
    const message = failureMessage(err);
    await finish("failed", message).catch((e: unknown) => log.warn({ err: e }, "[publish] couldn't record a run"));
    throw new Error(message, { cause: err });
  }
}

async function publishPage(
  dest: PublishDestination,
  adapter: PublishAdapter,
  page: DueMoment[],
  settings: FileWriteSettings,
  checkedAt: Date,
  ctx: JobContext<PublishResult, PublishExtra>,
  dryRun: boolean,
  counts: PublishCounts,
): Promise<void> {
  const albumsTracked = tracksAlbums(dest);
  const withFile = page.filter((m) => m.original);
  counts.noEdit += page.length - withFile.length;
  const sources = await resolveOriginalPaths(withFile.map((m) => m.original!));
  const strips = dest.hideSensitive
    ? await stripPlans(
        dest.userId,
        withFile.flatMap((m) =>
          m.speciesId ? [{ capture_id: m.captureId, species_id: m.speciesId, region_id: m.regionId }] : [],
        ),
      )
    : new Map();

  let batch: Pending[] = [];
  for (const [i, m] of withFile.entries()) {
    ctx.throwIfCancelled();
    const source = sources[i];
    // On a drive that isn't connected: stays due, so it goes once the drive is back.
    if (!source.connected || !source.path) {
      counts.waiting++;
      continue;
    }
    const meta = await momentMetadata(dest.userId, m.captureId, settings, strips.get(m.captureId) ?? null);
    const l = m.ledger;
    if (
      l &&
      l.originalId === m.original!.id &&
      l.sourceSha256 === m.original!.contentHash &&
      l.metadataHash === meta.hash
    ) {
      // Same file, same metadata: at most a new album to put it in.
      if (dryRun) continue;
      const added = albumsTracked ? m.albums.filter((a) => !l.albums.includes(a)) : [];
      if (added.length > 0) await adapter.addToAlbums([l.remoteRef], added);
      await pool.query(
        `UPDATE publish_ledger SET checked_at = $3, albums = $4 WHERE destination_id = $1 AND capture_id = $2`,
        [dest.id, m.captureId, checkedAt, [...new Set([...l.albums, ...added])].sort()],
      );
      continue;
    }
    batch.push({ moment: m, meta, source: source.path });
    if (batch.length >= BATCH) {
      await sendBatch(dest, adapter, batch, settings, checkedAt, ctx, dryRun, counts, albumsTracked);
      batch = [];
    }
  }
  if (batch.length > 0) await sendBatch(dest, adapter, batch, settings, checkedAt, ctx, dryRun, counts, albumsTracked);
}

/** Whether the moment's ledger copy is of the same photo version, so only its metadata changed. */
const sameVersion = (m: Pending["moment"]) =>
  !!m.ledger && m.ledger.originalId === m.original!.id && m.ledger.sourceSha256 === m.original!.contentHash;

async function sendBatch(
  dest: PublishDestination,
  adapter: PublishAdapter,
  batch: Pending[],
  settings: FileWriteSettings,
  checkedAt: Date,
  ctx: JobContext<PublishResult, PublishExtra>,
  dryRun: boolean,
  counts: PublishCounts,
  albumsTracked: boolean,
): Promise<void> {
  const rendered: Array<{ p: Pending; r: Rendered; item: PublishItem }> = [];
  try {
    for (const p of batch) {
      ctx.throwIfCancelled();
      try {
        const r = await renderMoment(p.source, p.meta, settings);
        const item: PublishItem = {
          captureId: p.moment.captureId,
          filename: path.basename(r.file),
          takenAt: p.moment.takenAt,
          sha1: r.sha1,
          file: r.file,
          albums: albumsTracked ? p.moment.albums : [],
          previousRef: p.moment.ledger?.remoteRef ?? null,
          previousSidecars: p.moment.ledger?.sidecars ?? {},
          replaceSha1: sameVersion(p.moment) ? p.moment.ledger!.sentSha1 : undefined,
        };
        rendered.push({ p, r, item });
      } catch (err) {
        // A source that can't be read or written to the temp folder: counted, the rest go on.
        if ((err as NodeJS.ErrnoException)?.code === "ENOSPC") throw err;
        counts.failed++;
        log.warn({ err, captureId: p.moment.captureId }, "[publish] couldn't make the copy to send");
      }
    }
    if (rendered.length === 0) return;
    const there = await adapter.existing(
      rendered.map((x) => x.item),
      ctx.signal,
    );
    for (const { p, r, item } of rendered) {
      const m = p.moment;
      const known = there.get(m.captureId);
      if (dryRun) {
        if (known) counts.alreadyThere++;
        else counts.toSend++;
        if (!known && p.meta.strip) counts.sensitive++;
        continue;
      }
      // Between files only, so nothing is half sent.
      ctx.throwIfCancelled();
      ctx.update({ currentItem: item.filename });
      const sent = known ?? (await adapter.send(r.file, item));
      const ref = typeof sent === "string" ? sent : sent.ref;
      const sidecars = typeof sent === "string" ? {} : sent.sidecars;
      if (item.albums.length > 0) await adapter.addToAlbums([ref], item.albums);
      await writeLedger(dest, m, p.meta, r.sha1, ref, item.albums, sidecars, checkedAt);
      if (known) counts.alreadyThere++;
      else {
        counts.sent++;
        if (p.meta.strip) counts.sensitive++;
      }
      ctx.update({ processed: counts.sent + counts.alreadyThere, counts });
      const old = m.ledger;
      if (dest.retireReplaced && old && old.remoteRef !== ref) {
        // The adapter leaves the old item alone unless its bytes are still what Lifer sent.
        await adapter
          .retire(old.remoteRef, old.sentSha1, old.sidecars)
          .catch((err: unknown) =>
            log.warn({ err, captureId: m.captureId }, "[publish] couldn't retire a replaced edit"),
          );
      }
    }
  } finally {
    await Promise.all(rendered.map((x) => x.r.dispose()));
  }
}

/** Whether anything can be sent to this destination now, without rendering anything. */
async function hasDue(dest: PublishDestination, on: readonly Mode[]): Promise<boolean> {
  return (await selectDue(dest, on, { limit: 1, sendable: true })).length > 0;
}

/** One tick: a run for each confirmed, unpaused destination with something due. */
export async function publishDueDestinations(): Promise<void> {
  const res = await pool.query(
    `SELECT * FROM publish_destinations WHERE confirmed_at IS NOT NULL AND NOT paused ORDER BY created_at`,
  );
  for (const row of res.rows) {
    const dest = toDestination(row);
    if (publishJob(dest.id).status.running) continue;
    const on = await userModes(dest.userId);
    if (!publishAvailable(on)) continue;
    if (await hasDue(dest, on)) requestPublish(dest);
  }
}

const TICK_MS = 15 * 60 * 1000;

/** Every 15 minutes, where Publish can ever be offered (never in a Lifer desktop). */
export function startPublishing(): void {
  if (!publishAvailable(MODES)) return;
  const tick = () =>
    void publishDueDestinations().catch((err: unknown) => log.warn({ err }, "[publish] scheduled run failed"));
  setInterval(tick, TICK_MS).unref();
  tick();
}
