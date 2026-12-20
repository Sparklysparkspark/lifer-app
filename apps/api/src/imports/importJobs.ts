// Imports running in the background, every kind in one list (importJobsRoutes.ts): an Import page
// folder, a library import, a watched folder's run. Each is a row in import_jobs, so a reload or a
// restart finds it as it was: running ones carry on, paused ones stay paused.
//
// An Import page folder is read here, not by the page, so it carries on wherever the person goes:
// its files are listed (counted as found), then each new photo gets the page's quick check and its
// match, each result kept on the file's row for the review list to rebuild from. Every folder
// shares the same few checks at a time: photos on the person's screen first, then one photo from
// each folder in turn. Nothing is copied or prepared for a file until the person imports it.
import path from "node:path";
import { pool } from "@lifer/core/db.js";
import { log } from "@lifer/core/lib/log.js";
import { isDirectory } from "@lifer/core/lib/allowedPaths.js";
import { canonicalPath, isWithin } from "@lifer/core/lib/pathContainment.js";
import { ACCEPTED_VIDEO_EXTENSIONS } from "@lifer/core/uploads/formats.js";
import { lookAtFolder } from "../uploads/knownFiles.js";
import { inspectFile, speciesSetupPending } from "../uploads/inspect.js";
import { matchPace } from "../uploads/matchPace.js";
import { hashFile } from "../lib/stagedUploads.js";
import { describeError } from "../lib/job.js";

export type ImportJobState = "scanning" | "running" | "paused" | "offline" | "done" | "failed";

interface JobFile {
  idx: number;
  path: string;
  wanted: boolean;
  video: boolean;
  quick: boolean;
  done: boolean;
}

interface FolderRun {
  id: string;
  userId: string;
  root: string;
  state: ImportJobState;
  scanned: boolean;
  regionId: string | null;
  /** Where on the page it was started. */
  scope: string | null;
  /** New files are checked at once; false when the page picks photos first. */
  wanted: boolean;
  found: number;
  files: JobFile[];
  byPath: Map<string, JobFile>;
  /** Photos to check, and how many are still unmatched. */
  total: number;
  left: number;
  /** Below these, every file is settled for that step. */
  next: { quick: number; match: number };
  busy: Set<number>;
  /** While the folder is listed: aborted by cancel. */
  scan: AbortController | null;
  /** A listing's waits on a pause: it reads many files at once, and each one waits. */
  waits: Array<() => void>;
}

const wake = (run: FolderRun) => run.waits.splice(0).forEach((go) => go());

const runs = new Map<string, FolderRun>();
// Cancelled, or replaced after a restart: its late answers are dropped.
const live = (run: FolderRun) => runs.get(run.id) === run;
// Per user: the paths on the person's screen, the first one first.
const focus = new Map<string, string[]>();
const MAX_FOCUS = 200;
// Quick checks are light (EXIF, a hash lookup); matching runs the models.
const QUICK_SLOTS = 4;
const MATCH_SLOTS = { slow: 1, normal: 2 } as const;
// A match looks this far past its folder's first unmatched photo for one whose quick check is in,
// so a folder of 60,000 never walks its whole list for each pick.
const LOOK_AHEAD = 500;
const OFFLINE_CHECK_MS = 10_000;
const SPECIES_CHECK_MS = 5_000;
let quickBusy = 0;
let matchBusy = 0;
let turn = 0;
let offlineTimer: NodeJS.Timeout | null = null;

const VIDEO = new Set(ACCEPTED_VIDEO_EXTENSIONS.map((e) => e.toLowerCase()));
// Videos are checked by the page itself (their frames), so the job lists them and leaves them be.
const isVideo = (name: string) => VIDEO.has(path.extname(name).toLowerCase());
// Burst frames are joined by an id; a job's file has no upload until imported, so it gets this one.
const burstId = (run: FolderRun, idx: number) => `importjob_${run.id}_${idx}`;

function newRun(
  id: string,
  userId: string,
  root: string,
  state: ImportJobState,
  params: { regionId: string | null; wanted: boolean; scope?: string | null },
): FolderRun {
  return {
    id,
    userId,
    root,
    state,
    scanned: false,
    regionId: params.regionId,
    scope: params.scope ?? null,
    wanted: params.wanted,
    found: 0,
    files: [],
    byPath: new Map(),
    total: 0,
    left: 0,
    next: { quick: 0, match: 0 },
    busy: new Set(),
    scan: null,
    waits: [],
  };
}

function setFiles(run: FolderRun, files: JobFile[]): void {
  run.files = files;
  run.byPath = new Map(files.map((f) => [f.path, f]));
  const checked = files.filter((f) => f.wanted && !f.video);
  run.total = checked.length;
  run.left = checked.filter((f) => !f.done).length;
  run.next = { quick: 0, match: 0 };
}

async function save(run: FolderRun, state: ImportJobState, error: string | null = null): Promise<void> {
  run.state = state;
  await pool
    .query(`UPDATE import_jobs SET state = $2, error = $3, found = $4, scanned = $5 WHERE id = $1`, [
      run.id,
      state,
      error,
      run.found,
      run.scanned,
    ])
    .catch((err: unknown) => log.warn({ err }, "[import-jobs] couldn't save a job's state"));
}

/** Starts reading a folder for the Import page's review. The job is listed at once, counting its
 *  photos as it finds them. */
export async function startFolderJob(
  userId: string,
  folder: string,
  params: { regionId: string | null; wanted: boolean; scope: string | null },
): Promise<string> {
  // The same folder, or one inside a folder still being read there the same way, joins that job.
  // A finished one doesn't: the folder is listed again for its new photos.
  const target = canonicalPath(folder);
  for (const run of runs.values())
    if (
      run.userId === userId &&
      run.scope === params.scope &&
      run.wanted === params.wanted &&
      run.state !== "failed" &&
      run.state !== "done" &&
      isWithin(canonicalPath(run.root), target)
    )
      return run.id;
  // A failed job never checks the files it holds: the new one takes them over.
  for (const run of [...runs.values()])
    if (
      run.userId === userId &&
      run.scope === params.scope &&
      run.state === "failed" &&
      (isWithin(target, canonicalPath(run.root)) || isWithin(canonicalPath(run.root), target))
    )
      await removeFolderJob(run);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO import_jobs (user_id, kind, paths, state, params) VALUES ($1, 'folder', $2, 'scanning', $3)
     RETURNING id`,
    [userId, [folder], params],
  );
  const run = newRun(rows[0].id, userId, folder, "scanning", params);
  runs.set(run.id, run);
  void scan(run);
  return run.id;
}

async function scan(run: FolderRun): Promise<void> {
  const ctl = new AbortController();
  run.scan = ctl;
  try {
    if (!(await isDirectory(run.root))) return void (await goOffline(run));
    // Its files can be read and shown (isAllowedSource) while it's still being listed.
    await pool.query(
      `INSERT INTO import_source_folders (user_id, path, photo_count) VALUES ($1, $2, 0) ON CONFLICT DO NOTHING`,
      [run.userId, run.root],
    );
    const files = await lookAtFolder(run.userId, run.root, {
      hash: true,
      found: async (n) => {
        run.found = n;
        while (run.state === "paused" && !ctl.signal.aborted) await new Promise<void>((r) => run.waits.push(r));
        if (ctl.signal.aborted) throw new Error("Cancelled");
      },
    });
    if (ctl.signal.aborted) return;
    // A drive unplugged mid-listing reads as an empty folder.
    if (!(await isDirectory(run.root))) return void (await goOffline(run));
    await pool.query(`DELETE FROM import_job_files WHERE job_id = $1`, [run.id]);
    // Files another job on the same page still holds (the folder added again) stay with it.
    const held = await pool.query<{ path: string }>(
      `SELECT f.path FROM import_job_files f JOIN import_jobs j ON j.id = f.job_id
        WHERE j.user_id = $1 AND j.id <> $2 AND j.params->>'scope' IS NOT DISTINCT FROM $3::text
          AND f.path = ANY($4::text[])`,
      [run.userId, run.id, run.scope, files.map((f) => f.path)],
    );
    const heldPaths = new Set(held.rows.map((r) => r.path));
    const rows = files
      .filter((f) => !heldPaths.has(f.path))
      .map((f, idx) => ({
        idx,
        path: f.path,
        name: f.name,
        size: f.size,
        mtime_ms: f.mtimeMs,
        fingerprint: f.fingerprint,
        status: f.status,
        match: f.match,
        edited: f.edited,
        wanted: run.wanted && f.status === "new",
      }));
    for (let i = 0; i < rows.length; i += 2000)
      await pool.query(
        `INSERT INTO import_job_files (job_id, idx, path, name, size, mtime_ms, fingerprint, status, match, edited, wanted)
         SELECT $1, f.idx, f.path, f.name, f.size, f.mtime_ms, f.fingerprint, f.status, f.match, f.edited, f.wanted
           FROM jsonb_to_recordset($2::jsonb) AS f(idx int, path text, name text, size bigint, mtime_ms float8,
                fingerprint text, status text, match jsonb, edited boolean, wanted boolean)`,
        [run.id, JSON.stringify(rows.slice(i, i + 2000))],
      );
    // Cancelled meanwhile (its row is gone), or superseded.
    if (!live(run)) return;
    setFiles(
      run,
      rows.map((r) => ({
        idx: r.idx,
        path: r.path,
        wanted: r.wanted,
        video: isVideo(r.name),
        quick: false,
        done: false,
      })),
    );
    run.found = rows.length;
    run.scanned = true;
    await save(run, run.left === 0 ? "done" : run.state === "paused" ? "paused" : "running");
    pump();
  } catch (err) {
    if (ctl.signal.aborted || !live(run)) return;
    if (!(await isDirectory(run.root))) return void (await goOffline(run));
    log.warn({ err, folder: run.root }, "[import-jobs] couldn't read a folder");
    await save(run, "failed", describeError(err));
  } finally {
    if (run.scan === ctl) run.scan = null;
  }
}

// Its drive unplugged: it waits, and carries on where it was once the folder is back.
async function goOffline(run: FolderRun): Promise<void> {
  if (run.state === "offline" || run.state === "paused") return;
  await save(run, "offline");
  offlineTimer ??= setInterval(() => void checkOffline(), OFFLINE_CHECK_MS);
  offlineTimer.unref?.();
}

async function checkOffline(): Promise<void> {
  const waiting = [...runs.values()].filter((r) => r.state === "offline");
  if (waiting.length === 0 && offlineTimer) {
    clearInterval(offlineTimer);
    offlineTimer = null;
  }
  for (const run of waiting) {
    if (!(await isDirectory(run.root))) continue;
    // A slow drive can outlast a tick: an earlier check or the user may have moved or cancelled it.
    if (!live(run) || run.state !== "offline") continue;
    if (run.scanned) {
      await save(run, "running");
      pump();
    } else {
      await save(run, "scanning");
      void scan(run);
    }
  }
}

type Step = "quick" | "match";

function needs(step: Step, run: FolderRun, f: JobFile): boolean {
  if (!f.wanted || f.video || f.done || run.busy.has(f.idx)) return false;
  return step === "quick" ? !f.quick : f.quick;
}
// Settled for good: never needs this step again.
const settled = (step: Step, f: JobFile) => !f.wanted || f.video || f.done || (step === "quick" && f.quick);

function nextIn(run: FolderRun, step: Step): JobFile | null {
  let i = run.next[step];
  while (i < run.files.length && settled(step, run.files[i])) i++;
  run.next[step] = i;
  for (let j = i; j < Math.min(run.files.length, i + LOOK_AHEAD); j++)
    if (needs(step, run, run.files[j])) return run.files[j];
  return null;
}

function pick(step: Step): { run: FolderRun; file: JobFile; onScreen: boolean } | null {
  const active = [...runs.values()].filter((r) => r.state === "running");
  if (active.length === 0) return null;
  for (const [userId, paths] of focus)
    for (const p of paths)
      for (const run of active) {
        const file = run.userId === userId ? run.byPath.get(p) : undefined;
        if (file && needs(step, run, file)) return { run, file, onScreen: true };
      }
  for (let i = 0; i < active.length; i++) {
    const run = active[(turn + i) % active.length];
    const file = nextIn(run, step);
    if (file) {
      turn = (turn + i + 1) % active.length;
      return { run, file, onScreen: false };
    }
  }
  return null;
}

function pump(): void {
  for (let next = quickBusy < QUICK_SLOTS && pick("quick"); next; next = quickBusy < QUICK_SLOTS && pick("quick"))
    void check(next.run, next.file, "quick", next.onScreen);
  const slots = MATCH_SLOTS[matchPace()];
  for (let next = matchBusy < slots && pick("match"); next; next = matchBusy < slots && pick("match"))
    void check(next.run, next.file, "match", next.onScreen);
}

// What the review needs of a check: no preview (the page has its own) or per-request numbers.
function slim(res: Awaited<ReturnType<typeof inspectFile>>, region: string | null) {
  const { previewDataUrl: _p, pace: _pace, matchingMs: _m, stagedId: _s, uploadId: _u, burst: _b, ...rest } = res;
  return { ...rest, region };
}

async function check(run: FolderRun, file: JobFile, step: Step, onScreen: boolean): Promise<void> {
  const quick = step === "quick";
  if (quick) quickBusy++;
  else matchBusy++;
  run.busy.add(file.idx);
  try {
    const regionId = run.regionId;
    const res = await inspectFile(
      run.userId,
      {
        path: file.path,
        filename: path.basename(file.path),
        mimetype: null,
        // The quick check needs no hash: the listing already set aside files the library has.
        sha256: quick ? "" : await hashFile(file.path),
      },
      {
        regionId,
        cameraRegion: true,
        clientVectors: null,
        uploadId: quick ? null : burstId(run, file.idx),
        quick,
        sourcePath: quick ? file.path : null,
        received: null,
        started: performance.now(),
        job: { priority: onScreen ? "interactive" : "background" },
      },
    );
    if (!live(run)) return;
    const region = (regionId && res.gps?.regionId) || regionId;
    await bump(
      `UPDATE import_job_files SET ${quick ? "quick" : "result"} = $3, version = nextval('import_job_file_version')
        WHERE job_id = $1 AND idx = $2`,
      [run.id, file.idx, slim(res, region)],
    );
    if (quick) file.quick = true;
    else {
      settle(run, file);
      if (res.burst) await poolBurst(run, res.burst);
      if (res.waitingForSpecies) waitForSpecies();
    }
  } catch (err) {
    if (!live(run)) return;
    // The drive went: the file is tried again once it's back.
    if (!(await isDirectory(run.root))) return void (await goOffline(run));
    log.warn({ err, file: file.path }, "[import-jobs] couldn't check a photo");
    // Left for the person to name by hand, as a failed check on the page is.
    await bump(
      `UPDATE import_job_files SET result = '{"failed":true}', version = nextval('import_job_file_version')
        WHERE job_id = $1 AND idx = $2`,
      [run.id, file.idx],
    ).catch(() => {});
    file.quick = true;
    settle(run, file);
  } finally {
    if (quick) quickBusy--;
    else matchBusy--;
    run.busy.delete(file.idx);
    pump();
  }
}

// One at a time, so they commit in version order: a page reading after a version never skips one.
let bumping: Promise<unknown> = Promise.resolve();
function bump(sql: string, params: unknown[]): Promise<unknown> {
  const next = bumping.then(() => pool.query(sql, params));
  bumping = next.catch(() => {});
  return next;
}

function settle(run: FolderRun, file: JobFile): void {
  if (file.done) return;
  file.done = true;
  run.left--;
  if (run.left === 0 && run.state === "running") void save(run, "done");
}

// Photos matched while species were still being set up are matched again once setup is done.
// The page keeps a species the person picked; only the suggestions change.
let speciesTimer: NodeJS.Timeout | null = null;
function waitForSpecies(): void {
  speciesTimer ??= setInterval(() => {
    if (speciesSetupPending(false)) return;
    clearInterval(speciesTimer!);
    speciesTimer = null;
    void rematchWaiting().catch((err: unknown) => log.warn({ err }, "[import-jobs] couldn't match photos again"));
  }, SPECIES_CHECK_MS);
  speciesTimer.unref?.();
}

async function rematchWaiting(): Promise<void> {
  for (const run of runs.values()) {
    const { rows } = await pool.query<{ idx: number }>(
      `SELECT idx FROM import_job_files WHERE job_id = $1 AND (result->>'waitingForSpecies')::boolean`,
      [run.id],
    );
    if (!live(run)) continue;
    for (const { idx } of rows) {
      const file = run.files[idx];
      if (!file?.wanted || !file.done || run.busy.has(idx)) continue;
      file.done = false;
      run.left++;
      run.next.match = Math.min(run.next.match, idx);
    }
    if (rows.length > 0 && run.state === "done") await save(run, "running");
  }
  pump();
}

type Suggestion = { id: string; source?: string };
// The other frames already matched take the burst's pooled ranking, keeping a species their own
// keywords named on top, as the page does for photos it checks itself.
async function poolBurst(run: FolderRun, burst: { uploadIds: string[]; suggestions: Suggestion[] }): Promise<void> {
  const prefix = `importjob_${run.id}_`;
  const mates = burst.uploadIds.filter((id) => id.startsWith(prefix)).map((id) => Number(id.slice(prefix.length)));
  if (mates.length === 0) return;
  const { rows } = await pool.query<{ idx: number; result: { suggestions?: Suggestion[]; failed?: boolean } }>(
    `SELECT idx, result FROM import_job_files WHERE job_id = $1 AND idx = ANY($2::int[]) AND result IS NOT NULL`,
    [run.id, mates],
  );
  for (const { idx, result } of rows) {
    if (result.failed || !result.suggestions) continue;
    const keyword = result.suggestions[0]?.source === "keyword_tag" ? result.suggestions[0] : null;
    const suggestions = keyword
      ? [keyword, ...burst.suggestions.filter((s) => s.id !== keyword.id)]
      : burst.suggestions;
    await bump(
      `UPDATE import_job_files SET result = $3, version = nextval('import_job_file_version')
        WHERE job_id = $1 AND idx = $2`,
      [run.id, idx, { ...result, suggestions }],
    );
  }
}

// --- What the routes call ---

export function folderRun(userId: string, id: string): FolderRun | null {
  const run = runs.get(id);
  return run && run.userId === userId ? run : null;
}

export function folderProgress(run: FolderRun) {
  return { state: run.state, found: run.found, processed: run.total - run.left, total: run.total };
}

export async function pauseFolderJob(run: FolderRun): Promise<void> {
  if (run.state === "done" || run.state === "failed" || run.state === "paused") return;
  await save(run, "paused");
}

export async function resumeFolderJob(run: FolderRun): Promise<void> {
  if (run.state !== "paused" && run.state !== "failed") return;
  if (run.scanned) {
    await save(run, run.left === 0 ? "done" : "running");
    pump();
  } else {
    await save(run, "scanning");
    wake(run);
    if (!run.scan) void scan(run);
  }
}

/** Cancel, or clear a finished one: its review goes with it; photos imported from it stay. */
export async function removeFolderJob(run: FolderRun): Promise<void> {
  runs.delete(run.id);
  run.scan?.abort();
  wake(run);
  await pool.query(`DELETE FROM import_jobs WHERE id = $1`, [run.id]);
}

/** Files the page imported or removed: out of the job, and the job gone once none is left. */
export async function forgetFiles(run: FolderRun, idx: number[]): Promise<void> {
  await pool.query(`DELETE FROM import_job_files WHERE job_id = $1 AND idx = ANY($2::int[])`, [run.id, idx]);
  for (const i of idx) {
    const file = run.files[i];
    if (!file?.wanted) continue;
    file.wanted = false;
    if (file.video) continue;
    run.total--;
    if (!file.done) run.left--;
  }
  // Gone once no new photo is left: one waiting to be picked keeps it, for the grid after a reload.
  const left = run.scanned
    ? await pool.query(`SELECT 1 FROM import_job_files WHERE job_id = $1 AND status = 'new' LIMIT 1`, [run.id])
    : null;
  if (left?.rows.length === 0) await removeFolderJob(run);
  else if (run.left === 0 && run.state === "running") await save(run, "done");
}

/** What the person sees now, checked first, and the region the page matches for. */
export async function focusOn(userId: string, paths: string[], regionId: string | null | undefined): Promise<void> {
  focus.set(userId, paths.slice(0, MAX_FOCUS));
  if (regionId !== undefined)
    for (const run of runs.values())
      if (run.userId === userId && run.regionId !== regionId) {
        run.regionId = regionId;
        await pool.query(
          `UPDATE import_jobs SET params = params || jsonb_build_object('regionId', $2::text) WHERE id = $1`,
          [run.id, regionId],
        );
      }
  pump();
}

/** On startup: every folder job as it was. A listing cut short starts again; paused ones wait. */
export async function resumeFolderJobs(): Promise<void> {
  const { rows } = await pool.query<{
    id: string;
    user_id: string;
    paths: string[];
    state: ImportJobState;
    params: { regionId: string | null; wanted: boolean; scope?: string | null };
    scanned: boolean;
    found: number;
  }>(
    `SELECT id, user_id, paths, state, params, scanned, found FROM import_jobs WHERE kind = 'folder' ORDER BY created_at`,
  );
  for (const row of rows) {
    if (runs.has(row.id)) continue;
    const run = newRun(row.id, row.user_id, row.paths[0], row.state, row.params);
    run.found = row.found;
    run.scanned = row.scanned;
    if (row.scanned) {
      const files = await pool.query<{
        idx: number;
        path: string;
        name: string;
        wanted: boolean;
        quick: boolean;
        done: boolean;
      }>(
        // One matched while species were being set up is matched again.
        `SELECT idx, path, name, wanted, quick IS NOT NULL AS quick,
                result IS NOT NULL AND (result->>'waitingForSpecies') IS DISTINCT FROM 'true' AS done
           FROM import_job_files WHERE job_id = $1 ORDER BY idx`,
        [row.id],
      );
      // idx is the place in the listing (forgetFiles reads run.files[idx]); forgotten files leave gaps.
      const byIdx: JobFile[] = [];
      for (const f of files.rows)
        byIdx[f.idx] = {
          idx: f.idx,
          path: f.path,
          wanted: f.wanted,
          video: isVideo(f.name),
          quick: f.quick,
          done: f.done,
        };
      setFiles(
        run,
        Array.from(byIdx, (f, i) => f ?? { idx: i, path: "", wanted: false, video: false, quick: true, done: true }),
      );
    }
    runs.set(run.id, run);
    if (row.state === "scanning") void scan(run);
    else if (row.state === "offline") {
      run.state = "running";
      await goOffline(run);
    } else if (row.state === "done" && run.left > 0) {
      // Matched while species were being set up: matched again once they're in.
      if (speciesSetupPending(false)) waitForSpecies();
      else await save(run, "running");
    }
  }
  pump();
}

/** For tests: forget the in-memory runs, as a restart would. */
export function forgetRunsForTests(): void {
  for (const run of runs.values()) {
    run.scan?.abort();
    wake(run);
  }
  runs.clear();
  focus.clear();
  if (speciesTimer) clearInterval(speciesTimer);
  speciesTimer = null;
}
