// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Imports in the background: an Import page folder is listed and checked by the job, several run at
// once, each pauses, resumes and cancels on its own, and a restart finds them as they were.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Whether species packs are still being set up, as the first-run download reports it.
const setup = vi.hoisted(() => ({ pending: false }));
vi.mock("../offlinePacks/download.js", async (orig) => ({
  ...(await orig<typeof import("../offlinePacks/download.js")>()),
  packSetupPending: () => setup.pending,
}));

const url = process.env.TEST_DATABASE_URL;
const LOCAL_EMAIL = "local@lifer.app";
const LAUNCH_TOKEN = "import-jobs-test-launch-token";

interface Job {
  id: string;
  kind: string;
  paths: string[];
  state: string;
  found: number;
  processed: number;
  total: number;
}

describe.skipIf(!url)("import jobs", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;
  let userId: string;
  let localUserExisted = false;
  let jobs: typeof import("./importJobs.js");

  const call = (method: "GET" | "POST" | "DELETE", u: string, payload?: object) =>
    app.inject({ method, url: `/api${u}`, headers: { "x-lifer-launch-token": LAUNCH_TOKEN }, payload });
  const list = async () => (await call("GET", "/imports/jobs")).json<{ jobs: Job[] }>().jobs;
  const job = async (id: string) => (await list()).find((j) => j.id === id);
  const until = async (id: string, ok: (j: Job | undefined) => boolean, ms = 20_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const j = await job(id);
      if (ok(j)) return j;
      if (Date.now() > end) throw new Error(`job ${id} stuck: ${JSON.stringify(j)}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  async function folder(name: string, count: number): Promise<string> {
    const at = path.join(dir, name);
    mkdirSync(path.join(at, "day 2"), { recursive: true });
    for (let i = 0; i < count; i++)
      await sharp({
        create: { width: 24, height: 16, channels: 3, background: { r: i % 255, g: 80, b: (i * 7) % 255 } },
      })
        .jpeg()
        .toFile(path.join(at, i % 2 ? "day 2" : "", `IMG_${i}.jpg`));
    return at;
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "lifer-import-jobs-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = path.join(dir, "library");
    process.env.APP_DATA_DIR = path.join(dir, "app-data");
    process.env.SINGLE_USER_MODE = "1";
    process.env.LIFER_LAUNCH_TOKEN = LAUNCH_TOKEN;
    process.env.LIFER_ALLOW_UNTOKENED_DESKTOP = "0";
    mkdirSync(process.env.DATA_DIR, { recursive: true });
    db = new pg.Pool({ connectionString: url });
    localUserExisted = (await db.query(`SELECT 1 FROM users WHERE email = $1`, [LOCAL_EMAIL])).rows.length > 0;
    jobs = await import("./importJobs.js");
    const { importJobsRoutes } = await import("./importJobsRoutes.js");
    const { libraryRoutes } = await import("../library/routes.js");
    app = Fastify();
    await app.register(importJobsRoutes, { prefix: "/api" });
    await app.register(libraryRoutes, { prefix: "/api" });
    await app.ready();
    await call("GET", "/imports/jobs");
    userId = (await db.query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [LOCAL_EMAIL])).rows[0].id;
  });

  afterAll(async () => {
    jobs?.forgetRunsForTests();
    await app?.close();
    if (db) {
      for (const t of ["import_jobs", "import_source_folders", "import_source_files"])
        await db.query(`DELETE FROM ${t} WHERE user_id = $1`, [userId]);
      if (!localUserExisted) await db.query(`DELETE FROM users WHERE email = $1`, [LOCAL_EMAIL]);
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("lists a folder at once, checks every photo, and keeps the results for the review", async () => {
    const at = await folder("trip", 6);
    const { id } = (await call("POST", "/imports/jobs/folder", { path: at })).json<{ id: string }>();
    expect((await job(id))?.kind).toBe("folder");
    const done = await until(id, (j) => j?.state === "done");
    expect(done).toMatchObject({ found: 6, processed: 6, total: 6, paths: [at] });

    const res = (await call("GET", `/imports/jobs/${id}/files`)).json<{
      files: Array<{ idx: number; name: string; wanted: boolean; quick: object | null; result: object | null }>;
      version: string;
    }>();
    expect(res.files).toHaveLength(6);
    expect(res.files.every((f) => f.wanted && f.quick && f.result)).toBe(true);
    // Nothing changed since: an empty answer.
    expect((await call("GET", `/imports/jobs/${id}/files?after=${res.version}`)).json().files).toEqual([]);

    // Imported or removed on the page: gone from the job, and the job once none is left.
    await call("POST", `/imports/jobs/${id}/forget`, { idx: [0, 1] });
    expect((await call("GET", `/imports/jobs/${id}/files`)).json().files).toHaveLength(4);
    await call("POST", `/imports/jobs/${id}/forget`, { idx: [2, 3, 4, 5] });
    expect(await job(id)).toBeUndefined();
  });

  it("runs several at once, each paused and cancelled on its own", async () => {
    const big = await folder("big", 40);
    const small = await folder("small", 4);
    const a = (await call("POST", "/imports/jobs/folder", { path: big })).json<{ id: string }>().id;
    await call("POST", `/imports/jobs/${a}/pause`);
    const b = (await call("POST", "/imports/jobs/folder", { path: small })).json<{ id: string }>().id;
    expect((await list()).filter((j) => j.kind === "folder").map((j) => j.id)).toEqual([a, b]);

    // The paused one waits (mid-listing or mid-check) while the other finishes.
    await until(b, (j) => j?.state === "done");
    const held = await job(a);
    expect(held?.state).toBe("paused");
    await new Promise((r) => setTimeout(r, 300));
    expect((await job(a))?.processed).toBe(held?.processed);

    await call("POST", `/imports/jobs/${a}/resume`);
    await until(a, (j) => (j?.processed ?? 0) > 0 || j?.state === "done");
    // Cancelled: gone, its work stops, the other stays.
    await call("DELETE", `/imports/jobs/${a}`);
    expect(await job(a)).toBeUndefined();
    // A page still reading it hears it's gone, rather than an error.
    expect((await call("GET", `/imports/jobs/${a}/files`)).json()).toMatchObject({ files: [], gone: true });
    expect((await db.query(`SELECT 1 FROM import_job_files WHERE job_id = $1`, [a])).rows).toHaveLength(0);
    expect((await job(b))?.state).toBe("done");
    await call("DELETE", `/imports/jobs/${b}`);
  });

  it("carries on after a pause while its files are being read, many at once", async () => {
    const at = await folder("paused listing", 12);
    const { id } = (await call("POST", "/imports/jobs/folder", { path: at })).json<{ id: string }>();
    const run = jobs.folderRun(userId, id)!;
    // All listed, none read yet.
    while (run.found < 12) await new Promise((r) => setImmediate(r));
    await jobs.pauseFolderJob(run);
    await vi.waitFor(() => expect(run.waits).toHaveLength(12));
    await call("POST", `/imports/jobs/${id}/resume`);
    expect(await until(id, (j) => j?.state === "done")).toMatchObject({ found: 12, processed: 12 });
    await call("DELETE", `/imports/jobs/${id}`);
  });

  it("puts the photos on screen first", async () => {
    const at = await folder("focus", 30);
    const last = path.join(at, "day 2", "IMG_29.jpg");
    await call("POST", "/imports/jobs/focus", { paths: [last] });
    const id = (await call("POST", "/imports/jobs/folder", { path: at })).json<{ id: string }>().id;
    const seen = async () =>
      (await call("GET", `/imports/jobs/${id}/files`))
        .json<{ files: Array<{ path: string; result: object | null }> }>()
        .files.some((f) => f.path === last && f.result);
    const end = Date.now() + 20_000;
    while (!(await seen()) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    // The last photo in the folder, matched among the first few of 30.
    expect((await job(id))!.processed).toBeLessThan(10);
    await call("POST", "/imports/jobs/focus", { paths: [] });
    await call("DELETE", `/imports/jobs/${id}`);
  });

  it("finds a running job after a restart, and keeps a paused one paused", async () => {
    const running = await folder("again", 8);
    const waiting = await folder("later", 8);
    const r = (await call("POST", "/imports/jobs/folder", { path: running })).json<{ id: string }>().id;
    const w = (await call("POST", "/imports/jobs/folder", { path: waiting })).json<{ id: string }>().id;
    await call("POST", `/imports/jobs/${w}/pause`);
    await call("POST", `/imports/jobs/${r}/pause`);
    await until(r, (j) => j?.state === "paused");
    await call("POST", `/imports/jobs/${r}/resume`);

    // A quit: the jobs live only in the database, then start again from it.
    jobs.forgetRunsForTests();
    await new Promise((r) => setTimeout(r, 100));
    await jobs.resumeFolderJobs();
    expect((await job(w))?.state).toBe("paused");
    await until(r, (j) => j?.state === "done");
    const files = (await call("GET", `/imports/jobs/${r}/files`)).json<{ files: Array<{ result: object | null }> }>();
    expect(files.files).toHaveLength(8);
    expect(files.files.every((f) => f.result)).toBe(true);

    await call("POST", `/imports/jobs/${w}/resume`);
    await until(w, (j) => j?.state === "done");
    for (const id of [r, w]) await call("DELETE", `/imports/jobs/${id}`);
  }, 40_000);

  it("waits for a folder whose drive goes, and carries on once it's back", async () => {
    const at = await folder("unplugged", 3);
    const moved = `${at}-away`;
    const { renameSync } = await import("node:fs");
    const id = (await call("POST", "/imports/jobs/folder", { path: at })).json<{ id: string }>().id;
    await call("POST", `/imports/jobs/${id}/pause`);
    await until(id, (j) => j?.state === "paused");
    renameSync(at, moved);
    await call("POST", `/imports/jobs/${id}/resume`);
    await until(id, (j) => j?.state === "offline");
    renameSync(moved, at);
    await until(id, (j) => j?.state === "done", 30_000);
    await call("DELETE", `/imports/jobs/${id}`);
  }, 40_000);

  it("matches photos again once species packs finish setting up", async () => {
    type Files = { files: Array<{ result: { waitingForSpecies?: boolean } | null }>; version: string };
    const at = await folder("first run", 3);
    setup.pending = true;
    const id = (
      await call("POST", "/imports/jobs/folder", { path: at, regionId: "00000000-0000-4000-8000-000000000001" })
    ).json<{ id: string }>().id;
    await until(id, (j) => j?.state === "done");
    const first = (await call("GET", `/imports/jobs/${id}/files`)).json<Files>();
    expect(first.files.map((f) => f.result?.waitingForSpecies)).toEqual([true, true, true]);

    // Setup done: each is matched again by itself, no longer waiting.
    setup.pending = false;
    const end = Date.now() + 20_000;
    let again: Files["files"] = [];
    while (Date.now() < end) {
      again = (await call("GET", `/imports/jobs/${id}/files?after=${first.version}`)).json<Files>().files;
      if (again.length === 3 && again.every((f) => f.result?.waitingForSpecies === false)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(again.map((f) => f.result?.waitingForSpecies)).toEqual([false, false, false]);
    expect(await until(id, (j) => j?.state === "done")).toMatchObject({ processed: 3, total: 3 });
    await call("DELETE", `/imports/jobs/${id}`);
  }, 40_000);

  it("matches photos left waiting for species again after a restart", async () => {
    const at = await folder("restart first run", 2);
    setup.pending = true;
    const id = (
      await call("POST", "/imports/jobs/folder", { path: at, regionId: "00000000-0000-4000-8000-000000000001" })
    ).json<{ id: string }>().id;
    await until(id, (j) => j?.state === "done");
    jobs.forgetRunsForTests();
    setup.pending = false;
    await jobs.resumeFolderJobs();
    await vi.waitFor(
      async () => {
        const files = (await call("GET", `/imports/jobs/${id}/files`)).json<{
          files: Array<{ result: { waitingForSpecies?: boolean } | null }>;
        }>().files;
        expect(files.map((f) => f.result?.waitingForSpecies)).toEqual([false, false]);
      },
      { timeout: 20_000, interval: 100 },
    );
    await call("DELETE", `/imports/jobs/${id}`);
  }, 40_000);

  it("joins a folder already being read, or one inside it, to that job", async () => {
    const at = await folder("twice", 2);
    const start = (p: string, scope = "import") =>
      call("POST", "/imports/jobs/folder", { path: p, scope }).then((r) => r.json<{ id: string }>().id);
    const id = await start(at);
    // Still being read: paused keeps it from finishing first.
    await call("POST", `/imports/jobs/${id}/pause`);
    expect(await start(at)).toBe(id);
    expect(await start(path.join(at, "day 2"))).toBe(id);
    // Another place on the page keeps its own, and so does picking first.
    const other = await start(at, "trip");
    expect(other).not.toBe(id);
    const picking = (await call("POST", "/imports/jobs/folder", { path: at, scope: "import", pickFirst: true })).json<{
      id: string;
    }>().id;
    expect(picking).not.toBe(id);
    for (const j of [id, other, picking]) await call("DELETE", `/imports/jobs/${j}`);
  });

  it("lists a finished folder again for its new photos, leaving the ones its first job holds", async () => {
    const at = await folder("added again", 2);
    const start = () =>
      call("POST", "/imports/jobs/folder", { path: at, scope: "import" }).then((r) => r.json<{ id: string }>().id);
    const first = await start();
    await until(first, (j) => j?.state === "done");
    copyFileSync(path.join(at, "IMG_0.jpg"), path.join(at, "IMG_new.jpg"));
    await sharp({ create: { width: 24, height: 16, channels: 3, background: { r: 9, g: 9, b: 200 } } })
      .jpeg()
      .toFile(path.join(at, "IMG_new.jpg"));
    const second = await start();
    expect(second).not.toBe(first);
    await until(second, (j) => j?.state === "done");
    const names = (await call("GET", `/imports/jobs/${second}/files`))
      .json<{ files: Array<{ name: string }> }>()
      .files.map((f) => f.name);
    expect(names).toEqual(["IMG_new.jpg"]);
    for (const j of [first, second]) await call("DELETE", `/imports/jobs/${j}`);
  });

  it("lists every photo of a folder whose earlier job failed, in place of that job", async () => {
    const at = await folder("failed before", 2);
    const start = () =>
      call("POST", "/imports/jobs/folder", { path: at, scope: "import" }).then((r) => r.json<{ id: string }>().id);
    const first = await start();
    await until(first, (j) => j?.state === "done");
    // Failed after listing its files, then a restart.
    await db.query(`UPDATE import_jobs SET state = 'failed' WHERE id = $1`, [first]);
    jobs.forgetRunsForTests();
    await jobs.resumeFolderJobs();
    const second = await start();
    await until(second, (j) => j?.state === "done");
    const files = (await call("GET", `/imports/jobs/${second}/files`)).json<{ files: object[] }>().files;
    expect([files.length, await job(first)]).toEqual([2, undefined]);
    await call("DELETE", `/imports/jobs/${second}`);
  });

  it("keeps a pick-first folder until its last photo is picked or cleared", async () => {
    const at = await folder("pick first", 2);
    const id = (await call("POST", "/imports/jobs/folder", { path: at, pickFirst: true })).json<{ id: string }>().id;
    await until(id, (j) => j?.state === "done");
    await call("POST", `/imports/jobs/${id}/forget`, { idx: [0] });
    expect(await job(id)).toBeDefined();
    await call("POST", `/imports/jobs/${id}/forget`, { idx: [1] });
    expect(await job(id)).toBeUndefined();
  });

  it("leaves out NAS and catalog folders", async () => {
    const at = await folder("nas", 2);
    for (const skip of ["@eaDir", "Photos Library.photoslibrary"]) {
      mkdirSync(path.join(at, skip));
      copyFileSync(path.join(at, "IMG_0.jpg"), path.join(at, skip, "IMG_0.jpg"));
    }
    const id = (await call("POST", "/imports/jobs/folder", { path: at })).json<{ id: string }>().id;
    expect(await until(id, (j) => j?.state === "done")).toMatchObject({ found: 2 });
    await call("DELETE", `/imports/jobs/${id}`);
  });

  it("lists a library import with the others, paused and resumed from the list", async () => {
    const at = await folder("library import", 6);
    expect((await call("POST", "/library/reimport", { paths: [at] })).statusCode).toBe(200);
    const lib = (await list()).find((j) => j.kind === "library" && j.paths[0] === at);
    expect(lib?.paths).toEqual([at]);
    expect((await call("POST", `/imports/jobs/${lib!.id}/pause`)).statusCode).toBe(200);
    expect((await job(lib!.id))?.state).toBe("paused");
    expect((await db.query(`SELECT state FROM import_jobs WHERE id = $1`, [lib!.id])).rows[0].state).toBe("paused");
    await call("POST", `/imports/jobs/${lib!.id}/resume`);
    const done = await until(lib!.id, (j) => j?.state === "done");
    expect(done?.processed).toBe(6);
    // Cleared from the list once seen.
    await call("DELETE", `/imports/jobs/${lib!.id}`);
    expect(await job(lib!.id)).toBeUndefined();
  }, 30_000);
});
