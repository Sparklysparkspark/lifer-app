// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Keep in step: a fixture catalogue edited between reads, as Lightroom would leave it.
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000009471";
const PRIMA = "eeeeeeee-0000-4000-8000-000000009472";
const ALBA = "eeeeeeee-0000-4000-8000-000000009473";
const LR_EPOCH_S = 978_307_200;
const log = { error: () => {} };

// The desktop app's own credential stands in as a header; without it the real check answers.
vi.mock("../../auth/session.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../auth/session.js")>();
  return {
    ...real,
    requireAuth: Object.assign(
      async (request: { headers: Record<string, unknown>; user?: unknown }, reply: unknown) => {
        if (request.headers["x-test-user"]) request.user = { id: USER, email: "lrwatch@test" };
        else await real.requireAuth(request as never, reply as never);
      },
      { authKind: "session" as const },
    ),
  };
});

const SCHEMA = `
  CREATE TABLE AgLibraryRootFolder (id_local INTEGER PRIMARY KEY, absolutePath TEXT, name TEXT);
  CREATE TABLE AgLibraryFolder (id_local INTEGER PRIMARY KEY, pathFromRoot TEXT, rootFolder INTEGER);
  CREATE TABLE AgLibraryFile (id_local INTEGER PRIMARY KEY, baseName TEXT, extension TEXT, folder INTEGER);
  CREATE TABLE Adobe_images (id_local INTEGER PRIMARY KEY, id_global TEXT, touchTime REAL, rating REAL, pick REAL,
    colorLabels TEXT, captureTime TEXT, rootFile INTEGER, masterImage INTEGER);
  CREATE TABLE AgHarvestedExifMetadata (id_local INTEGER PRIMARY KEY, image INTEGER, gpsLatitude REAL, gpsLongitude REAL);
  CREATE TABLE AgLibraryIPTC (id_local INTEGER PRIMARY KEY, image INTEGER, caption TEXT);
  CREATE TABLE AgLibraryKeyword (id_local INTEGER PRIMARY KEY, id_global TEXT, name TEXT, parent INTEGER);
  CREATE TABLE AgLibraryKeywordImage (id_local INTEGER PRIMARY KEY, image INTEGER, tag INTEGER);
  CREATE TABLE AgLibraryCollection (id_local INTEGER PRIMARY KEY, name TEXT, parent INTEGER, creationId TEXT);
  CREATE TABLE AgLibraryCollectionContent (id_local INTEGER PRIMARY KEY, collection INTEGER, content TEXT, owningModule TEXT);
  CREATE TABLE AgLibraryCollectionImage (id_local INTEGER PRIMARY KEY, collection INTEGER, image INTEGER);
  CREATE TABLE Adobe_variablesTable (id_local INTEGER PRIMARY KEY, id_global TEXT, name TEXT, value TEXT);
`;

// Lightroom's seconds from 2001: long ago, or later than anything Lifer wrote.
const OLD = 788_918_400;
const later = () => Date.now() / 1000 - LR_EPOCH_S + 3600;

describe.skipIf(!url)("Keep in step re-read", () => {
  let db: pg.Pool;
  let dir: string;
  let resync: typeof import("./watch.js").resync;
  let mod: typeof import("./watch.js");
  let apply: typeof import("./apply.js");
  let readCatalog: typeof import("./catalog.js").readCatalog;
  const captures: string[] = [];
  let app: FastifyInstance;
  const call = (method: "GET" | "PUT" | "POST", url: string, payload?: object, signedIn = true) =>
    app.inject({ method, url: `/api${url}`, payload, headers: signedIn ? { "x-test-user": "1" } : {} });

  const edit = (file: string, sql: string) => {
    const lr = new DatabaseSync(file);
    lr.exec(sql);
    lr.close();
  };
  const capture = async (id: string) =>
    (
      await db.query<{ tags: string[]; species_id: string; identification_state: string; event: string | null }>(
        `SELECT c.tags, c.species_id, c.identification_state, t.name AS event
         FROM captures_all c LEFT JOIN trips t ON t.id = c.trip_id WHERE c.id = $1`,
        [id],
      )
    ).rows[0];

  /** A catalogue of `photos` photos under /sync/<name>/, each also in Lifer. */
  async function catalogue(name: string, photos: number, domain: (i: number) => string) {
    const file = path.join(dir, `${name}.lrcat`);
    const lr = new DatabaseSync(file);
    lr.exec(SCHEMA);
    lr.exec(`
      INSERT INTO AgLibraryRootFolder VALUES (1, '/sync/${name}/', '${name}');
      INSERT INTO AgLibraryFolder VALUES (1, '', 1);
      INSERT INTO Adobe_variablesTable (name, value) VALUES ('Adobe_DBID', 'CAT-${name}');
    `);
    const ids: string[] = [];
    for (let i = 1; i <= photos; i++) {
      lr.exec(`INSERT INTO AgLibraryFile VALUES (${i}, 'IMG_${i}', 'CR3', 1);
        INSERT INTO Adobe_images VALUES (${i}, 'IMG-${i}', ${OLD}, NULL, 0, NULL, '2024-05-0${(i % 9) + 1}T10:00:00', ${i}, NULL);`);
      const wildlife = domain(i) === "wildlife";
      const c = await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, species_id, fingerprint, taken_at, domain, identification_state)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [
          USER,
          wildlife ? PRIMA : null,
          `${name}-${i}`,
          `2024-05-0${(i % 9) + 1}T10:00:00Z`,
          domain(i),
          wildlife ? "suggested" : "confirmed",
        ],
      );
      await db.query(
        `INSERT INTO originals (user_id, capture_id, kind, ref_type, ref, managed, content_hash, file_size)
         VALUES ($1, $2, 'raw', 'path', $3, false, $3, 1)`,
        [USER, c.rows[0].id, `/sync/${name}/IMG_${i}.CR3`],
      );
      ids.push(c.rows[0].id);
    }
    lr.close();
    // The first read makes the catalogue's sync row.
    await readCatalog(file, USER);
    return { file, uuid: `CAT-${name}`, ids };
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.SINGLE_USER_MODE = "1";
    // A request without the app's launch secret is signed out.
    process.env.LIFER_ALLOW_UNTOKENED_DESKTOP = "0";
    process.env.LIFER_LAUNCH_TOKEN = "lrwatch-launch-secret";
    dir = mkdtempSync(path.join(tmpdir(), "lifer-lr-watch-"));
    process.env.APP_DATA_DIR = dir;
    db = new pg.Pool({ connectionString: url });
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = ANY($1::uuid[])`, [[PRIMA, ALBA]]);
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'lrwatch@test', 'x', '{wildlife,general}')`,
      [USER],
    );
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class) VALUES
         ($1, 947471, 'Lrsyncia prima', 'First Sync Heron', 'aves'), ($2, 947472, 'Lrsyncia alba', 'White Sync Heron', 'aves')`,
      [PRIMA, ALBA],
    );
    mod = await import("./watch.js");
    resync = mod.resync;
    apply = await import("./apply.js");
    ({ readCatalog } = await import("./catalog.js"));
    app = Fastify();
    await app.register(cookie);
    await app.register((await import("./routes.js")).lightroomRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.query(`DELETE FROM trips WHERE user_id = $1`, [USER]);
      await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
      await db.query(`DELETE FROM species WHERE id = ANY($1::uuid[])`, [[PRIMA, ALBA]]);
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("adds, renames, removes and merges keywords across reads, with the rules for species and events", async () => {
    const cat = await catalogue("main", 3, (i) => (i === 1 ? "wildlife" : "general"));
    captures.push(...cat.ids);
    const [c1, c2, c3] = cat.ids;
    edit(
      cat.file,
      `INSERT INTO AgLibraryKeyword VALUES
         (1, 'KW-1', 'Species', NULL), (2, 'KW-2', 'Lrsyncia alba', 1),
         (3, 'KW-3', 'Events', NULL), (4, 'KW-4', 'Summer Fair', 3), (5, 'KW-5', 'Family', NULL),
         (6, 'KW-6', 'Private', NULL), (7, 'KW-7', 'Teams', NULL), (8, 'KW-8', 'Football', 7), (9, 'KW-9', 'Lions', 8),
         (10, 'KW-10', 'Dance Night', 3);
       INSERT INTO AgLibraryKeywordImage (image, tag) VALUES (1, 2), (1, 5), (2, 4), (2, 5), (2, 9), (2, 6), (3, 4), (3, 10);`,
    );
    await db.query(`UPDATE lightroom_catalogs SET ignored = '{KW-6}' WHERE user_id = $1 AND catalog_uuid = $2`, [
      USER,
      cat.uuid,
    ]);

    const first = await resync(USER, cat.uuid, log);
    expect(first.batch).not.toBeNull();
    // A keyword beats a suggestion.
    expect(await capture(c1)).toMatchObject({ species_id: ALBA, identification_state: "confirmed", tags: ["Family"] });
    // Sports is off, so Teams is a plain tag; the ignored keyword is never read; a new event is made.
    expect(await capture(c2)).toMatchObject({ tags: ["Family", "Lions"], event: "Summer Fair" });
    // Two events: the newest is kept and the photo named.
    expect(await capture(c3)).toMatchObject({ event: "Dance Night" });
    const summary = await mod.syncSummary(USER, cat.uuid);
    expect(summary.batches[0].newEvents.map((e) => e.name).sort()).toEqual(["Dance Night", "Summer Fair"]);
    expect(summary.batches[0].twoEvents).toEqual([{ captureId: c3, kept: "Dance Night", dropped: ["Summer Fair"] }]);

    // Nothing changed in Lightroom: nothing to do.
    expect((await resync(USER, cat.uuid, log)).batch).toBeNull();

    // Rename a tag keyword, take Lions off one photo, add Beach to another.
    const t = later();
    edit(
      cat.file,
      `UPDATE AgLibraryKeyword SET name = 'Family Trips' WHERE id_local = 5;
       DELETE FROM AgLibraryKeywordImage WHERE image = 2 AND tag = 9;
       INSERT INTO AgLibraryKeyword VALUES (11, 'KW-11', 'Beach', NULL);
       INSERT INTO AgLibraryKeywordImage (image, tag) VALUES (3, 11);
       UPDATE Adobe_images SET touchTime = ${t} WHERE id_local IN (2, 3);`,
    );
    expect((await resync(USER, cat.uuid, log)).batch).not.toBeNull();
    expect((await capture(c1)).tags).toEqual(["Family Trips"]);
    expect((await capture(c2)).tags).toEqual(["Family Trips"]);
    expect((await capture(c3)).tags).toEqual(["Beach"]);

    // Merge Beach into Family Trips, as Lightroom does, without touching the photo.
    edit(
      cat.file,
      `UPDATE AgLibraryKeywordImage SET tag = 5 WHERE tag = 11; DELETE FROM AgLibraryKeyword WHERE id_local = 11;`,
    );
    const merged = await resync(USER, cat.uuid, log);
    expect((await capture(c3)).tags).toEqual(["Family Trips"]);

    // Undo puts the merge back.
    expect(await apply.undoSync(USER, merged.batch!, log)).toBe(true);
    expect((await capture(c3)).tags).toEqual(["Beach"]);
  }, 60_000);

  it("pauses a restored catalogue that would take many keywords off, then skips it on request", async () => {
    const cat = await catalogue("restored", 30, () => "general");
    edit(
      cat.file,
      `INSERT INTO AgLibraryKeyword VALUES (1, 'KW-1', 'Bulk', NULL);
       INSERT INTO AgLibraryKeywordImage (image, tag) SELECT id_local, 1 FROM Adobe_images;`,
    );
    await resync(USER, cat.uuid, log);
    expect((await capture(cat.ids[0])).tags).toEqual(["Bulk"]);

    // A backup from before the keyword.
    edit(cat.file, `DELETE FROM AgLibraryKeywordImage;`);
    const read = await resync(USER, cat.uuid, log);
    expect(read).toMatchObject({ batch: null, paused: true });
    expect((await capture(cat.ids[0])).tags).toEqual(["Bulk"]);
    expect((await mod.syncSummary(USER, cat.uuid)).paused).toMatchObject({ removals: 30 });

    expect(await mod.settlePaused(USER, cat.uuid, false)).toBeNull();
    expect((await mod.syncSummary(USER, cat.uuid)).paused).toBeNull();
    expect((await capture(cat.ids[0])).tags).toEqual(["Bulk"]);
    expect((await resync(USER, cat.uuid, log)).batch).toBeNull();
  });

  it("trims old ledger rows to the last word on each value, so a later removal still reaches Lightroom", async () => {
    const cat = await catalogue("prune", 1, () => "general");
    const [c] = cat.ids;
    const row = (field: string, op: string, value: string, days: number) =>
      db.query(
        `INSERT INTO lightroom_sync_ledger (user_id, catalog_uuid, batch, capture_id, field, op, value, source, at)
         VALUES ($1, $2, gen_random_uuid(), $3, $4, $5, $6, 'lifer', now() - make_interval(days => $7))`,
        [USER, cat.uuid, c, field, op, value, days],
      );
    await row("tag", "add", "Kept", 90);
    await row("tag", "add", "Gone", 90);
    await row("tag", "remove", "gone", 60);
    await row("rating", "set", "2", 90);
    await row("rating", "set", "4", 60);
    await row("event_keyword", "remove", "Old Fair", 60);
    await row("tag", "add", "Fresh", 1);
    await row("tag", "remove", "fresh", 0);
    await mod.pruneLedger(USER);
    const left = await db.query(
      `SELECT field, op, value FROM lightroom_sync_ledger WHERE capture_id = $1 ORDER BY id`,
      [c],
    );
    expect(left.rows).toEqual([
      { field: "tag", op: "add", value: "Kept" },
      { field: "rating", op: "set", value: "4" },
      { field: "event_keyword", op: "remove", value: "Old Fair" },
      { field: "tag", op: "add", value: "Fresh" },
      { field: "tag", op: "remove", value: "fresh" },
    ]);
  });

  it("waits to be asked before merging two events, and names them", async () => {
    const cat = await catalogue("merge", 2, () => "general");
    edit(
      cat.file,
      `INSERT INTO AgLibraryKeyword VALUES (1, 'KW-1', 'Events', NULL), (2, 'KW-2', 'Spring Show', 1), (3, 'KW-3', 'Garden Show', 1);
       INSERT INTO AgLibraryKeywordImage (image, tag) VALUES (1, 2), (2, 3);`,
    );
    await resync(USER, cat.uuid, log);
    expect((await capture(cat.ids[0])).event).toBe("Spring Show");

    // Merge Spring Show into Garden Show, as Lightroom does.
    edit(
      cat.file,
      `UPDATE AgLibraryKeywordImage SET tag = 3 WHERE tag = 2; DELETE FROM AgLibraryKeyword WHERE id_local = 2;`,
    );
    expect(await resync(USER, cat.uuid, log)).toMatchObject({ batch: null, paused: true });
    expect((await capture(cat.ids[0])).event).toBe("Spring Show");
    expect((await mod.syncSummary(USER, cat.uuid)).paused?.merges).toEqual([
      { from: "Spring Show", into: "Garden Show" },
    ]);

    expect(await mod.settlePaused(USER, cat.uuid, true)).not.toBeNull();
    expect((await capture(cat.ids[0])).event).toBe("Garden Show");
  });

  it("renames an event with its keyword, and undo puts the old name back", async () => {
    const cat = await catalogue("rename", 1, () => "general");
    edit(
      cat.file,
      `INSERT INTO AgLibraryKeyword VALUES (1, 'KW-1', 'Events', NULL), (2, 'KW-2', 'Autumn Market', 1);
       INSERT INTO AgLibraryKeywordImage (image, tag) VALUES (1, 2);`,
    );
    await resync(USER, cat.uuid, log);
    edit(cat.file, `UPDATE AgLibraryKeyword SET name = 'Harvest Market' WHERE id_local = 2;`);
    const renamed = await resync(USER, cat.uuid, log);
    expect(renamed.batch).not.toBeNull();
    expect((await capture(cat.ids[0])).event).toBe("Harvest Market");

    expect(await apply.undoSync(USER, renamed.batch!, log)).toBe(true);
    expect((await capture(cat.ids[0])).event).toBe("Autumn Market");
  });

  it("serves Keep in step over HTTP: signed in only, checked input, the right shapes", async () => {
    const cat = await catalogue("http", 2, () => "general");
    for (const [method, url, body] of [
      ["GET", "/lightroom/sync"],
      ["PUT", "/lightroom/sync", { catalogUuid: cat.uuid, keepInStep: true }],
      ["GET", `/lightroom/sync/summary?catalog=${cat.uuid}`],
      ["POST", "/lightroom/sync/undo", { batch: USER }],
      ["POST", "/lightroom/sync/paused", { catalogUuid: cat.uuid, apply: true }],
    ] as const)
      expect((await call(method, url, body, false)).statusCode).toBe(401);

    // Settings
    expect((await call("PUT", "/lightroom/sync", { catalogUuid: cat.uuid, keepInStep: "yes" })).statusCode).toBe(400);
    expect((await call("PUT", "/lightroom/sync", { catalogUuid: cat.uuid, extra: 1 })).statusCode).toBe(400);
    expect((await call("PUT", "/lightroom/sync", { catalogUuid: "CAT-none", keepInStep: true })).statusCode).toBe(404);
    const put = await call("PUT", "/lightroom/sync", { catalogUuid: cat.uuid, keepInStep: true, ignored: ["KW-9"] });
    expect(put.json()).toEqual({ ok: true });
    const list = (await call("GET", "/lightroom/sync")).json<{
      catalogs: { catalogUuid: string; keepInStep: boolean; ignored: string[]; paused: boolean }[];
      running: boolean;
    }>();
    expect(list.running).toBe(false);
    expect(list.catalogs.find((c) => c.catalogUuid === cat.uuid)).toMatchObject({
      path: cat.file,
      keepInStep: true,
      ignored: ["KW-9"],
      paused: false,
      readThrough: null,
    });

    // A batch to list and undo.
    edit(
      cat.file,
      `INSERT INTO AgLibraryKeyword VALUES (1, 'KW-1', 'Harbour', NULL);
       INSERT INTO AgLibraryKeywordImage (image, tag) VALUES (1, 1);`,
    );
    const { batch } = await resync(USER, cat.uuid, log);
    expect((await call("GET", "/lightroom/sync/summary")).statusCode).toBe(400);
    const summary = await call("GET", `/lightroom/sync/summary?catalog=${cat.uuid}`);
    expect(summary.statusCode).toBe(200);
    expect(summary.json()).toMatchObject({
      error: null,
      paused: null,
      batches: [{ batch, photos: 1, tagsAdded: 1, tagsRemoved: 0, newEvents: [], twoEvents: [] }],
    });
    expect((await call("POST", "/lightroom/sync/undo", { batch: "not-a-uuid" })).statusCode).toBe(400);
    expect((await call("POST", "/lightroom/sync/undo", { batch: USER })).statusCode).toBe(404);
    expect((await call("POST", "/lightroom/sync/undo", { batch })).json()).toEqual({ ok: true });
    expect((await capture(cat.ids[0])).tags).toEqual([]);

    // A paused read, applied over HTTP.
    expect((await call("POST", "/lightroom/sync/paused", { catalogUuid: cat.uuid, apply: 1 })).statusCode).toBe(400);
    expect((await call("POST", "/lightroom/sync/paused", { catalogUuid: cat.uuid, apply: true })).statusCode).toBe(404);
    await db.query(`UPDATE lightroom_catalogs SET paused = $3 WHERE user_id = $1 AND catalog_uuid = $2`, [
      USER,
      cat.uuid,
      JSON.stringify({
        plan: {
          ops: [{ captureId: cat.ids[1], field: "tag", op: "add", value: "Quay", keywordUuid: null }],
          twoEvents: [],
          merges: [],
          removals: { tag: 0, event: 0 },
          held: { tag: 0, event: 0 },
        },
        links: [],
        dropLinks: [],
        photoLinks: [],
        readThrough: null,
        at: new Date().toISOString(),
      }),
    ]);
    expect(
      (await call("GET", "/lightroom/sync")).json<typeof list>().catalogs.find((c) => c.catalogUuid === cat.uuid),
    ).toMatchObject({ paused: true });
    expect((await call("POST", "/lightroom/sync/paused", { catalogUuid: cat.uuid, apply: true })).json()).toEqual({
      ok: true,
    });
    await mod.syncJob.settled();
    expect((await capture(cat.ids[1])).tags).toEqual(["Quay"]);
  }, 60_000);

  it("lists the catalogue's keywords and previews the first write into Lightroom", async () => {
    const cat = await catalogue("preview", 2, () => "general");
    for (const url of [`/lightroom/sync/keywords?catalog=${cat.uuid}`, `/lightroom/sync/preview?catalog=${cat.uuid}`]) {
      expect((await call("GET", url, undefined, false)).statusCode).toBe(401);
      expect((await call("GET", url.replace(cat.uuid, "CAT-none"))).statusCode).toBe(404);
    }
    edit(
      cat.file,
      `INSERT INTO AgLibraryKeyword VALUES (1, 'KW-1', 'Events', NULL), (2, 'KW-2', 'Harbour Fair', 1), (3, NULL, 'No id', NULL);
       INSERT INTO AgLibraryKeywordImage (image, tag) VALUES (1, 2);`,
    );
    const keywords = (await call("GET", `/lightroom/sync/keywords?catalog=${cat.uuid}`)).json();
    expect(keywords).toEqual({
      keywords: [
        { uuid: "KW-1", path: "Events" },
        { uuid: "KW-2", path: "Events > Harbour Fair" },
      ],
    });
    await resync(USER, cat.uuid, log);
    // One photo now holds the event; nothing has gone to Lightroom yet.
    expect((await call("GET", `/lightroom/sync/preview?catalog=${cat.uuid}`)).json()).toEqual({
      firstSync: true,
      photos: 1,
      keywords: 1,
    });
  });

  it("waits while Lightroom has the catalogue open, and for a quiet minute", async () => {
    const file = path.join(dir, "open.lrcat");
    writeFileSync(file, "");
    // Whole seconds, so the file system keeps the time exactly.
    const old = new Date(Math.floor(Date.now() / 1000 - 300) * 1000);
    utimesSync(file, old, old);
    expect(await mod.readyToRead(file, undefined)).toBe(old.getTime());
    expect(await mod.readyToRead(file, old.getTime())).toBeNull();
    writeFileSync(`${file}-journal`, "");
    expect(await mod.readyToRead(file, undefined)).toBeNull();
    rmSync(`${file}-journal`);
    utimesSync(file, new Date(), new Date());
    expect(await mod.readyToRead(file, undefined)).toBeNull();
    expect(await mod.readyToRead(path.join(dir, "missing.lrcat"), undefined)).toBeNull();
  });
});
