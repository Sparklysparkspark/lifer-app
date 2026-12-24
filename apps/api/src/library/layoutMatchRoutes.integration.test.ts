// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Matching a folder on a server install: the proposal, then apply saves the General rule and
// makes trips without changing anything in the folder, and each part undoes on its own.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeReferenceTree } from "./__fixtures__/referenceTree.js";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000213";
const TOKEN = "lifer_test_layout_match_213";

/** Every path under `dir` with its kind, size and modified time. */
async function treeHash(dir: string): Promise<string> {
  const lines: string[] = [];
  const visit = async (d: string) => {
    for (const e of (await readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      const s = await stat(p);
      lines.push(`${path.relative(dir, p)} ${e.isDirectory()} ${s.size} ${s.mtimeMs}`);
      if (e.isDirectory()) await visit(p);
    }
  };
  await visit(dir);
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/** Every file under `dir` with its bytes and modified time. */
async function filesUnder(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const p = path.join(e.parentPath, e.name);
    out.set(path.relative(dir, p), `${(await readFile(p)).toString("base64")} ${(await stat(p)).mtimeMs}`);
  }
  return out;
}

describe.skipIf(!url)("layout match routes", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir = "";
  let picked = "";
  let cookieName = "";

  const call = (method: "GET" | "POST", route: string, payload?: unknown) =>
    app.inject({ method, url: `/api${route}`, payload: payload as object, cookies: { [cookieName]: TOKEN } });
  const rules = async () =>
    (await db.query(`SELECT mode_filing_rules FROM users WHERE id = $1`, [USER])).rows[0].mode_filing_rules;
  const trips = async () =>
    (
      await db.query<{ name: string; kind: string; destination_folder: string; start_date: string }>(
        `SELECT name, kind, destination_folder, start_date::text FROM trips WHERE user_id = $1 ORDER BY name`,
        [USER],
      )
    ).rows;

  beforeAll(async () => {
    dataDir = await realpath(await mkdtemp(path.join(tmpdir(), "lifer-layout-match-routes-")));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    const { installSchemas } = await import("../lib/schema.js");
    const { layoutMatchRoutes } = await import("./layoutMatchRoutes.js");

    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'layout-match@test', 'x', '{wildlife,general}')`,
      [USER],
    );
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    // Inside the library, the folder a server allows.
    picked = path.join(dataDir, "Picture Folder");
    await makeReferenceTree(picked);

    app = Fastify();
    installSchemas(app);
    await app.register(cookie);
    await app.register(layoutMatchRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await db?.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db?.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    await rm(dataDir, { recursive: true, force: true });
  });

  const proposal = async (folder: string) => {
    const started = await call("POST", "/library/layout-match", { path: folder });
    expect(started.statusCode).toBe(202);
    const { id } = started.json();
    for (;;) {
      const res = (await call("GET", `/library/layout-match/${id}`)).json();
      if (!res.running) return res;
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  it("refuses a folder outside the server's allowed folders", async () => {
    const res = await call("POST", "/library/layout-match", { path: tmpdir() });
    expect(res.statusCode).toBe(403);
  });

  it("applies the confirmed layout without touching the folder, and undoes each part", async () => {
    const before = await treeHash(picked);
    const { id, proposal: p } = await proposal(picked);
    expect(p.found).toBe(true);
    expect(p.branches).toHaveLength(3);

    const applied = await call("POST", `/library/layout-match/${id}/apply`, { branches: [], makeTrips: true });
    expect(applied.json()).toEqual({ tripsCreated: 54, tripsSkipped: 0, importQueued: false });
    const rule = (await rules()).general.edit;
    expect(rule).toMatchObject({ folder: picked, subfolder: false, layout: p.branches[2].ruleLevels });
    expect(rule.branches).toEqual([
      { when: "event", levels: ["fixed:Family Events", "name:{event} {year}"] },
      { when: "trip", levels: ["fixed:Family Trips", "name:{trip} {year}"] },
      { when: "other", levels: p.branches[2].ruleLevels },
    ]);
    const made = await trips();
    expect(made).toContainEqual({
      name: "Christmas 2004",
      kind: "event",
      destination_folder: path.join(picked, "Family Events", "Christmas 2004"),
      start_date: "2004-01-01",
    });
    expect(made.filter((t) => t.kind === "trip")).toHaveLength(10);

    // A second apply skips folders that are already trips.
    const again = await call("POST", `/library/layout-match/${id}/apply`, { branches: [], makeTrips: true });
    expect(again.json()).toMatchObject({ tripsCreated: 0, tripsSkipped: 54 });
    // Trip records, saved at startup and on every change, stay out of the user's own folders.
    const { saveTripRecords } = await import("../lib/libraryRecords.js");
    await saveTripRecords(USER);
    expect(await treeHash(picked)).toBe(before);

    expect((await call("POST", `/library/layout-match/${id}/undo`, { part: "rule" })).statusCode).toBe(200);
    expect((await rules()).general.edit).toEqual(rule);
    expect((await call("POST", `/library/layout-match/${id}/undo`, { part: "trips" })).statusCode).toBe(200);
    expect(await trips()).toHaveLength(54);
  });

  it("undoes trips and the rule back to nothing, and refuses two branches of one kind", async () => {
    await db.query(`DELETE FROM trips WHERE user_id = $1`, [USER]);
    await db.query(`UPDATE users SET mode_filing_rules = '{}' WHERE id = $1`, [USER]);
    const { id } = await proposal(picked);
    const twoTrips = await call("POST", `/library/layout-match/${id}/apply`, {
      branches: [{ category: "Family Events", kind: "trip" }],
    });
    expect(twoTrips.statusCode).toBe(400);

    const res = await call("POST", `/library/layout-match/${id}/apply`, {
      branches: [{ category: "Family Events", kind: "leave" }],
      makeTrips: true,
    });
    expect(res.json()).toMatchObject({ tripsCreated: 10 });
    await call("POST", `/library/layout-match/${id}/undo`, { part: "rule" });
    await call("POST", `/library/layout-match/${id}/undo`, { part: "trips" });
    expect(await rules()).toEqual({});
    expect(await trips()).toEqual([]);
    expect((await call("POST", `/library/layout-match/${id}/undo`, { part: "trips" })).statusCode).toBe(409);
  });

  it("Reorganize for General files new photos into the matched folder and leaves what was there untouched", async () => {
    await db.query(`DELETE FROM trips WHERE user_id = $1`, [USER]);
    await db.query(`UPDATE users SET mode_filing_rules = '{}' WHERE id = $1`, [USER]);
    const { id } = await proposal(picked);
    await call("POST", `/library/layout-match/${id}/apply`, { branches: [], makeTrips: true });
    const party = path.join(picked, "Family Events", "Spring Picnic 1990");
    const tripId = (
      await db.query<{ id: string }>(`SELECT id FROM trips WHERE user_id = $1 AND destination_folder = $2`, [
        USER,
        party,
      ])
    ).rows[0].id;
    const { insertOriginal } = await import("../uploads/captureRows.js");
    const { pool } = await import("@lifer/core/db.js");
    const seed = async (file: string, trip: string | null, managed: boolean) => {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, `bytes ${path.basename(file)}`);
      const c = await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, fingerprint, taken_at, trip_id)
         VALUES ($1, 'general', gen_random_uuid()::text, '2026-03-14T12:00:00Z', $2) RETURNING id`,
        [USER, trip],
      );
      const kind = "jpeg" as const;
      const contentHash = `h-${path.basename(file)}`;
      return insertOriginal(pool, {
        userId: USER,
        captureId: c.rows[0].id,
        kind,
        ref: file,
        managed,
        contentHash,
        fileSize: 1,
      });
    };
    // What was there: photos added in place (in a trip's folder and a by-year one) and one Lifer filed into a trip.
    await seed(path.join(party, "IMG_0001.jpg"), tripId, false);
    await seed(path.join(picked, "Miscellaneous Photos by Year", "2001 Miscellaneous", "IMG_0002.jpg"), null, false);
    await seed(path.join(party, "IMG_0003.jpg"), tripId, true);
    const before = await filesUnder(picked);
    const { ORIGINALS_DIR } = await import("@lifer/core/config.js");
    const fresh = await seed(path.join(ORIGINALS_DIR, "Loose", "IMG_0004.jpg"), null, true);

    const { runReorganize, REORGANIZE_IDLE_COUNTS } = await import("../uploads/reorganizeOriginals.js");
    const ctx = { signal: new AbortController().signal, update: () => {}, throwIfCancelled: () => {} };
    const result = await runReorganize(ctx as never, USER, { ...REORGANIZE_IDLE_COUNTS }, undefined, "general");
    expect(result).toMatchObject({ moved: 1, failed: 0 });
    const ref = (await db.query<{ ref: string }>(`SELECT ref FROM originals WHERE id = $1`, [fresh])).rows[0].ref;
    expect(ref.startsWith(picked + path.sep)).toBe(true);
    const after = await filesUnder(picked);
    for (const [file, bytes] of before) expect(after.get(file), file).toBe(bytes);
    expect(after.size).toBe(before.size + 1);
    await db.query(`DELETE FROM originals WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
  });
});
