// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// With General on, a trip and an album count, list and cover General photos alongside Wildlife
// ones, and the Trashed Photos list shows and restores them. A Wildlife-only account reads as before.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const refileCaptures = vi.hoisted(() => vi.fn());
vi.mock("../uploads/reorganizeOriginals.js", () => ({ refileCaptures }));

const url = process.env.TEST_DATABASE_URL;
const MIXED = "6e6e6e6e-0000-4000-8000-000000000601";
const WILD = "6e6e6e6e-0000-4000-8000-000000000602";
const SPECIES = "6e6e6e6e-0000-4000-8000-00000000060a";
const TOKENS: Record<string, string> = {
  [MIXED]: "lifer_test_general_trips_601",
  [WILD]: "lifer_test_general_trips_602",
};

type Photo = { captureId: string; photoId: string };

describe.skipIf(!url)("General photos in trips, albums and the trash", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let cookieName: string;
  const trip: Record<string, string> = {};
  const general: Record<string, Photo> = {};
  const wild: Record<string, Photo> = {};

  const call = (user: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", route: string, payload?: unknown) =>
    app.inject({ method, url: route, payload: payload as object, cookies: { [cookieName]: TOKENS[user]! } });
  const listedTrip = async (user: string) =>
    (await call(user, "GET", "/api/trips")).json().trips.find((t: { id: string }) => t.id === trip[user]);

  async function addCapture(user: string, domain: "wildlife" | "general", takenAt: string): Promise<Photo> {
    const captureId = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, species_id, trip_id, fingerprint, quality_rating, taken_at)
         VALUES ($1, $2, $3, $4, gen_random_uuid()::text, 3, $5) RETURNING id`,
        [user, domain, domain === "wildlife" ? SPECIES : null, trip[user], takenAt],
      )
    ).rows[0].id;
    const photoId = (
      await db.query<{ id: string }>(
        `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, '/nowhere/d.webp', '/nowhere/t.webp') RETURNING id`,
        [captureId],
      )
    ).rows[0].id;
    await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [photoId, captureId]);
    return { captureId, photoId };
  }

  async function cleanup() {
    for (const user of [MIXED, WILD]) {
      await db.query(`DELETE FROM albums WHERE user_id = $1`, [user]);
      await db.query(`DELETE FROM trips WHERE user_id = $1`, [user]);
      await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE user_id = $1`, [user]);
      await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [user]);
      await db.query(`DELETE FROM users WHERE id = $1`, [user]);
    }
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-general-trips-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    const { tripsRoutes } = await import("./routes.js");
    const { albumRoutes } = await import("../albums/routes.js");
    const { trashRoutes } = await import("../captures/trash.js");

    await cleanup();
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 976601, 'Generalis iter', 'General Trip Bird', 'aves')`,
      [SPECIES],
    );
    for (const [user, modes] of [
      [MIXED, "{wildlife,general}"],
      [WILD, "{wildlife}"],
    ] as const) {
      await db.query(`INSERT INTO users (id, email, password_hash, modes) VALUES ($1, $2, 'x', $3)`, [
        user,
        `general-trips-${user.slice(-3)}@test`,
        modes,
      ]);
      await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
        hashToken(TOKENS[user]!),
        user,
      ]);
      trip[user] = (
        await db.query<{ id: string }>(
          `INSERT INTO trips (user_id, name, source_folder, destination_folder) VALUES ($1, 'Harbour', '/nowhere', '/nowhere') RETURNING id`,
          [user],
        )
      ).rows[0].id;
      wild[user] = await addCapture(user, "wildlife", "2026-05-05T12:00:00Z");
      general[user] = await addCapture(user, "general", "2026-05-06T12:00:00Z");
    }

    app = Fastify();
    await app.register(cookie);
    for (const routes of [tripsRoutes, albumRoutes, trashRoutes]) await app.register(routes, { prefix: "/api" });
    await app.ready();
  });

  beforeEach(() => refileCaptures.mockClear());

  afterAll(async () => {
    await app?.close();
    if (db) {
      await cleanup();
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  it("counts both kinds of photo on a trip, species only from Wildlife, and can be its cover", async () => {
    expect(await listedTrip(MIXED)).toMatchObject({ captureCount: 2, speciesCount: 1, kind: "trip" });
    const items = (await call(MIXED, "GET", `/api/trips/${trip[MIXED]}/photos`)).json().items;
    expect(items.map((i: { captureId: string }) => i.captureId)).toEqual([
      general[MIXED]!.captureId,
      wild[MIXED]!.captureId,
    ]);
    expect(items[0]).toMatchObject({ speciesId: null, scientificName: null, commonName: null });

    const pick = await call(MIXED, "PUT", `/api/trips/${trip[MIXED]}/cover`, { captureId: general[MIXED]!.captureId });
    expect(pick.statusCode).toBe(200);
    expect((await listedTrip(MIXED)).coverPhotoUrl).toBe(`/api/photos/${general[MIXED]!.photoId}/thumb`);
  });

  it("leaves a Wildlife-only account's trip as it was", async () => {
    expect(await listedTrip(WILD)).toMatchObject({ captureCount: 1, speciesCount: 1 });
    const items = (await call(WILD, "GET", `/api/trips/${trip[WILD]}/photos`)).json().items;
    expect(items.map((i: { captureId: string }) => i.captureId)).toEqual([wild[WILD]!.captureId]);
    const pick = await call(WILD, "PUT", `/api/trips/${trip[WILD]}/cover`, { captureId: general[WILD]!.captureId });
    expect(pick.statusCode).toBe(400);
  });

  it("re-files a trip's General files when it becomes an event, and again when set back", async () => {
    const setKind = (kind: string) => call(MIXED, "PATCH", `/api/trips/${trip[MIXED]}`, { kind });
    expect((await setKind("event")).statusCode).toBe(200);
    expect(refileCaptures).toHaveBeenCalledWith(MIXED, { captureIds: [general[MIXED]!.captureId] });
    expect((await call(MIXED, "GET", `/api/trips/${trip[MIXED]}`)).json().kind).toBe("event");

    refileCaptures.mockClear();
    expect((await setKind("event")).statusCode).toBe(200);
    expect(refileCaptures).not.toHaveBeenCalled();

    expect((await setKind("trip")).statusCode).toBe(200);
    expect(refileCaptures).toHaveBeenCalledWith(MIXED, { captureIds: [general[MIXED]!.captureId] });
    expect((await setKind("party")).statusCode).toBe(400);
  });

  it("counts General photos in an album and moves its cover off a trashed one", async () => {
    const album = (await call(MIXED, "POST", "/api/albums", { name: "Harbour days" })).json();
    await call(MIXED, "POST", `/api/albums/${album.id}/captures`, { captureIds: [general[MIXED]!.captureId] });
    await call(MIXED, "POST", `/api/albums/${album.id}/captures`, { captureIds: [wild[MIXED]!.captureId] });
    const listed = async () =>
      (await call(MIXED, "GET", "/api/albums")).json().albums.find((a: { id: string }) => a.id === album.id);
    expect(await listed()).toMatchObject({ captureCount: 2, coverPhotoId: general[MIXED]!.photoId });

    // Trashed, the General cover gives way; restored, it's back.
    expect((await call(MIXED, "DELETE", `/api/captures/${general[MIXED]!.captureId}`)).statusCode).toBe(200);
    expect(await listed()).toMatchObject({ captureCount: 1, coverPhotoId: wild[MIXED]!.photoId });
    const trash = (await call(MIXED, "GET", "/api/trash")).json().items;
    expect(trash).toEqual([
      expect.objectContaining({ captureId: general[MIXED]!.captureId, speciesId: null, speciesName: null }),
    ]);
    expect((await call(MIXED, "POST", `/api/trash/${general[MIXED]!.captureId}/restore`, {})).statusCode).toBe(200);
    expect(await listed()).toMatchObject({ captureCount: 2, coverPhotoId: general[MIXED]!.photoId });

    // A purged Wildlife cover is repointed at the General photo left.
    await call(MIXED, "PATCH", `/api/albums/${album.id}`, { coverPhotoId: wild[MIXED]!.photoId });
    await call(MIXED, "DELETE", `/api/captures/${wild[MIXED]!.captureId}`);
    expect((await call(MIXED, "POST", "/api/trash/empty", {})).statusCode).toBe(200);
    const stored = await db.query(`SELECT cover_photo_id FROM albums WHERE id = $1`, [album.id]);
    expect(stored.rows[0].cover_photo_id).toBe(general[MIXED]!.photoId);
  });

  it("lists no trip, event or album that only holds another mode's photos", async () => {
    const newTrip = async (user: string, name: string, kind: string) =>
      (
        await db.query<{ id: string }>(
          `INSERT INTO trips (user_id, name, source_folder, destination_folder, kind) VALUES ($1, $2, '/nowhere', '/nowhere', $3) RETURNING id`,
          [user, name, kind],
        )
      ).rows[0].id;
    const sportsEvent = async (user: string, name: string) => {
      const id = await newTrip(user, name, "event");
      await db.query(`INSERT INTO sports_events (trip_id, user_id, sport) VALUES ($1, $2, 'soccer')`, [id, user]);
      return id;
    };
    const listed = async (user: string, what: "trips" | "albums") =>
      (await call(user, "GET", `/api/${what}`))
        .json()
        [what].map((t: { name: string }) => t.name)
        .sort();

    for (const user of [MIXED, WILD]) {
      // As a synced Beaver account leaves them: a game with its photo, and a scheduled one with none.
      const game = await sportsEvent(user, "Lions v Tigers");
      await sportsEvent(user, "Lions v Owls");
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, trip_id, fingerprint, taken_at)
         VALUES ($1, 'sports', $2, gen_random_uuid()::text, '2026-03-14T10:00:00Z') RETURNING id`,
        [user, game],
      );
      await newTrip(user, "Market day", "event");
      await newTrip(user, "Next trip", "trip");
      const gameAlbum = await db.query<{ id: string }>(
        `INSERT INTO albums (user_id, name) VALUES ($1, 'Match day') RETURNING id`,
        [user],
      );
      await db.query(`INSERT INTO album_captures (album_id, capture_id) VALUES ($1, $2)`, [
        gameAlbum.rows[0].id,
        rows[0].id,
      ]);
      await db.query(`INSERT INTO albums (user_id, name) VALUES ($1, 'Empty')`, [user]);
    }

    // Wildlife alone: none of it, as before Sports; a new empty trip or album still shows.
    expect(await listed(WILD, "trips")).toEqual(["Harbour", "Next trip"]);
    expect(await listed(WILD, "albums")).toEqual(["Empty"]);
    // With General on: its own empty event shows, Sports' don't.
    expect(await listed(MIXED, "trips")).toEqual(["Harbour", "Market day", "Next trip"]);
    expect(await listed(MIXED, "albums")).toEqual(["Empty", "Harbour days"]);
  });
});
