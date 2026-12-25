// Finding vehicle photos already in the library (MOD6-11): reads the stored picture vectors of
// General photos, never their files, and only lists what looks like a vehicle. Nothing moves until
// the user confirms in Review. Each page's readings are kept, so a cancelled, restarted or repeated
// scan carries on where it stopped and never reads a photo twice for the same vector.
import { pool } from "@lifer/core/db.js";
import { EMBEDDING_MODEL_VERSION } from "@lifer/core/config.js";
import { isTextModelDownloaded } from "@lifer/core/species/textEmbedding.js";
import { VEHICLE_KINDS } from "@lifer/shared";
import { createJob, type JobContext } from "../lib/job.js";
import { capturesFor } from "../lib/modes.js";
import { judgeKind, kindPrompts } from "./picture.js";

export const SCAN_PAGE = 2000;
const FIRST_ID = "00000000-0000-0000-0000-000000000000";

const scanJob = createJob<null>("vehicle-library-scan");
// One run works through every account's scan in turn; each account's own progress, for its status.
const progress = new Map<string, { processed: number; total: number }>();

// General photos with a current vector the scan hasn't read yet.
const UNREAD = `FROM ${capturesFor(["general"])} c
  JOIN capture_embeddings ce ON ce.capture_id = c.id AND ce.model_version = $2
  LEFT JOIN vehicle_scan_results r ON r.capture_id = c.id
 WHERE c.user_id = $1 AND (r.capture_id IS NULL OR r.embedding_computed_at <> ce.computed_at)`;

const stillWanted = async (userId: string) =>
  (await pool.query(`SELECT 1 FROM vehicle_scans WHERE user_id = $1 AND finished_at IS NULL`, [userId])).rowCount !== 0;

async function scanUser(
  userId: string,
  prompts: Awaited<ReturnType<typeof kindPrompts>>,
  ctx: JobContext<null>,
): Promise<void> {
  const total = (
    await pool.query<{ n: number }>(`SELECT count(*)::int AS n ${UNREAD}`, [userId, EMBEDDING_MODEL_VERSION])
  ).rows[0].n;
  const mine = { processed: 0, total };
  progress.set(userId, mine);
  ctx.update({ processed: 0, total });
  let after = FIRST_ID;
  for (;;) {
    // Cancel ends a scan between pages; what's read so far is kept.
    if (ctx.signal.aborted || !(await stillWanted(userId))) return;
    const page = await pool.query<{ id: string; embedding: number[]; computed_at: string }>(
      `SELECT c.id, ce.embedding, ce.computed_at::text AS computed_at ${UNREAD} AND c.id > $3
        ORDER BY c.id LIMIT ${SCAN_PAGE}`,
      [userId, EMBEDDING_MODEL_VERSION, after],
    );
    if (page.rows.length === 0) break;
    // Every kind competes; the list shows only the user's kinds, so changing them needs no rescan.
    const read = page.rows.map((r) => judgeKind(r.embedding, prompts, VEHICLE_KINDS));
    await pool.query(
      `INSERT INTO vehicle_scan_results (capture_id, user_id, embedding_computed_at, kind, share)
       SELECT unnest($1::uuid[]), $2, unnest($3::timestamptz[]), unnest($4::text[]), unnest($5::real[])
       ON CONFLICT (capture_id) DO UPDATE SET embedding_computed_at = EXCLUDED.embedding_computed_at,
         kind = EXCLUDED.kind, share = EXCLUDED.share`,
      [
        page.rows.map((r) => r.id),
        userId,
        page.rows.map((r) => r.computed_at),
        read.map((k) => k?.kind ?? null),
        read.map((k) => k?.share ?? null),
      ],
    );
    after = page.rows[page.rows.length - 1].id;
    mine.processed += page.rows.length;
    ctx.update({ processed: mine.processed });
  }
  await pool.query(`UPDATE vehicle_scans SET finished_at = now() WHERE user_id = $1 AND finished_at IS NULL`, [userId]);
}

async function runScans(ctx: JobContext<null>): Promise<null> {
  if (!isTextModelDownloaded()) throw new Error("The picture model is still downloading. Try again once it's in.");
  const prompts = await kindPrompts();
  for (;;) {
    ctx.throwIfCancelled();
    const next = await pool.query<{ user_id: string }>(
      `SELECT user_id FROM vehicle_scans WHERE finished_at IS NULL ORDER BY started_at LIMIT 1`,
    );
    if (!next.rows[0]) return null;
    await scanUser(next.rows[0].user_id, prompts, ctx);
  }
}

// A scan asked for while a run is ending is picked up by the next one.
function kick(): void {
  if (!scanJob.start(runScans)) void scanJob.settled().then(() => scanJob.start(runScans));
}

/** Starts (or carries on) the account's scan. False when it's already running. */
export async function startVehicleScan(userId: string): Promise<boolean> {
  if (scanJob.status.running && (await stillWanted(userId))) return false;
  progress.delete(userId);
  await pool.query(
    `INSERT INTO vehicle_scans (user_id) VALUES ($1)
     ON CONFLICT (user_id) DO UPDATE SET started_at = now(), finished_at = NULL`,
    [userId],
  );
  kick();
  return true;
}

/** Stops the account's scan after the page it's on. False when none was running. */
export async function cancelVehicleScan(userId: string): Promise<boolean> {
  const res = await pool.query(
    `UPDATE vehicle_scans SET finished_at = now() WHERE user_id = $1 AND finished_at IS NULL`,
    [userId],
  );
  return res.rowCount !== 0;
}

/** Carries on any scan a quit cut short. */
export async function resumeVehicleScans(): Promise<void> {
  if ((await pool.query(`SELECT 1 FROM vehicle_scans WHERE finished_at IS NULL LIMIT 1`)).rowCount) kick();
}

export async function vehicleScanStatus(userId: string) {
  const scan = await pool.query<{ finished_at: string | null }>(
    `SELECT finished_at::text FROM vehicle_scans WHERE user_id = $1`,
    [userId],
  );
  const wanted = scan.rows[0] !== undefined && scan.rows[0].finished_at === null;
  const mine = progress.get(userId);
  return {
    running: wanted && scanJob.status.running,
    processed: mine?.processed ?? 0,
    total: mine?.total ?? 0,
    scannedAt: scan.rows[0]?.finished_at ?? null,
    error: wanted && !scanJob.status.running ? scanJob.status.error : null,
  };
}

/** Waits for the current run, for tests. */
export const vehicleScanSettled = () => scanJob.settled();
