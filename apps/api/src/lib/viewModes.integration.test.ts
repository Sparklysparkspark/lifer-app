// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The switcher's `?mode=` narrows the shown answers to one mode; without it they hold every mode
// that's on. Through the real route list, so the hook is the one the server registers.
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@lifer/core/species/textEmbedding.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lifer/core/species/textEmbedding.js")>()),
  isTextModelDownloaded: () => false,
}));

const url = process.env.TEST_DATABASE_URL;
const OWNER = "eeeeeeee-0000-4000-8000-000000000791";
const TOKEN = "lifer_test_view_modes_owner_791";
const SPECIES = "eeeeeeee-0000-4000-8000-000000000792";
const TRIP = "eeeeeeee-0000-4000-8000-000000000793";
const ALBUM = "eeeeeeee-0000-4000-8000-000000000794";

describe.skipIf(!url)("The view narrows what's shown to one mode", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let cookieName: string;
  let forgetModes: () => void;
  const ids: Record<string, string> = {};

  const get = async (route: string) => {
    const res = await app.inject({ method: "GET", url: `/api${route}`, cookies: { [cookieName]: TOKEN } });
    return { status: res.statusCode, body: res.json() };
  };
  const setModes = async (modes: string) => {
    await db.query(`UPDATE users SET modes = $2 WHERE id = $1`, [OWNER, modes]);
    forgetModes();
    (await import("../gallery/routes.js")).clearGallerySearchCaches();
    (await import("../gallery/folders.js")).clearFolderTreeCache();
  };
  const captured = (items: Array<{ captureId: string }>) => items.map((i) => i.captureId).sort();

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    ({ forgetModes } = await import("./modes.js"));

    await db.query(`DELETE FROM users WHERE id = $1`, [OWNER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'view-modes@test', 'x')`, [OWNER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      OWNER,
    ]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 915791, 'Visus modalis', 'View Plover', 'aves')`,
      [SPECIES],
    );
    await db.query(
      `INSERT INTO trips (id, user_id, name, source_folder, destination_folder) VALUES ($1, $2, 'Coast Walk', '/lib/Coast', '/lib/Coast')`,
      [TRIP, OWNER],
    );
    await db.query(`INSERT INTO albums (id, user_id, name) VALUES ($1, $2, 'Family Trips')`, [ALBUM, OWNER]);
    for (const [name, domain, trashed] of [
      ["w", "wildlife", false],
      ["g", "general", false],
      ["wt", "wildlife", true],
      ["gt", "general", true],
    ] as const) {
      const c = await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, species_id, fingerprint, taken_at, trip_id, deleted_at)
         VALUES ($1, $2, $3, $4, '2024-05-01T06:30:00Z', $5, $6) RETURNING id`,
        [OWNER, domain, domain === "wildlife" ? SPECIES : null, `view-modes-${name}`, TRIP, trashed ? "now()" : null],
      );
      const id = c.rows[0].id;
      const p = await db.query<{ id: string }>(
        `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, '/nowhere/d.webp', '/nowhere/t.webp') RETURNING id`,
        [id],
      );
      await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [p.rows[0].id, id]);
      await db.query(
        `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, user_id, content_hash, file_size)
         VALUES ($1, 'jpeg', 'path', $2, false, $3, $2, 1)`,
        [id, `/lib/Coast/${name}.jpg`, OWNER],
      );
      if (!trashed) await db.query(`INSERT INTO album_captures (album_id, capture_id) VALUES ($1, $2)`, [ALBUM, id]);
      ids[name] = id;
    }

    const { apiRoutes } = await import("../apiRoutes.js");
    app = Fastify();
    // As the server's own handler answers a thrown 4xx: { error: its message }.
    app.setErrorHandler((err: { statusCode?: number; message: string }, _request, reply) =>
      reply.code(err.statusCode ?? 500).send({ error: err.message }),
    );
    await app.register(cookie);
    await app.register(apiRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.query(`DELETE FROM users WHERE id = $1`, [OWNER]);
      await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
      await db.end();
    }
  });

  it("narrows the gallery, folders, months, album, trip, stats and trash, and holds both without it", async () => {
    await setModes("{wildlife,general}");
    for (const [mode, expected] of [
      ["general", { shown: [ids.g], trashed: [ids.gt] }],
      ["wildlife", { shown: [ids.w], trashed: [ids.wt] }],
      ["all", { shown: [ids.w, ids.g].sort(), trashed: [ids.wt, ids.gt].sort() }],
      [null, { shown: [ids.w, ids.g].sort(), trashed: [ids.wt, ids.gt].sort() }],
    ] as const) {
      const q = mode ? `?mode=${mode}` : "";
      const n = expected.shown.length;
      const gallery = await get(`/gallery${q}`);
      expect(gallery.status).toBe(200);
      expect(captured(gallery.body.items)).toEqual(expected.shown);
      expect(gallery.body.total).toBe(n);
      const folders = (await get(`/gallery/folders${q}`)).body.folders as Array<{
        key: string;
        counts: Record<string, number>;
      }>;
      const coast = folders.find((f) => f.key === "/lib/Coast")!;
      expect(Object.values(coast.counts).reduce((a, b) => a + b, 0)).toBe(n);
      expect((await get(`/gallery/months${q}`)).body.months).toEqual([{ month: "2024-05", count: n }]);
      const album = (await get(`/albums/${ALBUM}${q}`)).body;
      expect(captured(album.items)).toEqual(expected.shown);
      expect(album.itemCount).toBe(n);
      const albums = (await get(`/albums${q}`)).body.albums as Array<{ id: string; captureCount: number }>;
      expect(albums.find((a) => a.id === ALBUM)?.captureCount).toBe(n);
      expect(captured((await get(`/trips/${TRIP}/photos${q}`)).body.items)).toEqual(expected.shown);
      const trips = (await get(`/trips${q}`)).body.trips as Array<{ id: string; captureCount: number }>;
      expect(trips.find((t) => t.id === TRIP)?.captureCount).toBe(n);
      expect((await get(`/stats${q}`)).body.totalKeepers).toBe(n);
      expect(captured((await get(`/trash${q}`)).body.items)).toEqual(expected.trashed);
    }
  });

  it("marks each item with its mode", async () => {
    await setModes("{wildlife,general}");
    const items = (await get("/gallery")).body.items as Array<{ captureId: string; domain: string }>;
    expect(items.find((i) => i.captureId === ids.g)?.domain).toBe("general");
    expect(items.find((i) => i.captureId === ids.w)?.domain).toBe("wildlife");
    const trip = (await get(`/trips/${TRIP}/photos`)).body.items as Array<{ captureId: string; domain: string }>;
    expect(trip.find((i) => i.captureId === ids.g)?.domain).toBe("general");
  });

  it("refuses a mode that's off, or isn't a mode", async () => {
    await setModes("{wildlife}");
    const off = await get("/gallery?mode=general");
    expect(off.status).toBe(400);
    expect(off.body.error).toBe("That mode is off");
    expect((await get("/trash?mode=general")).status).toBe(400);
    expect((await get("/gallery?mode=cats")).status).toBe(400);
    expect(captured((await get("/gallery?mode=wildlife")).body.items)).toEqual([ids.w]);
  });
});
