// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// A photo outside Wildlife (no species) takes part in the shared features: album and trip
// membership, album counts and covers, tags, versions and the library records file.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "6e6e6e6e-0000-4000-8000-000000000001";
const SPECIES = "6e6e6e6e-0000-4000-8000-00000000000a";
const TOKEN = "lifer_test_general_photos_6e1";

describe.skipIf(!url)("photos outside Wildlife in shared features", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let tripFolder: string;
  let cookieName: string;
  let records: typeof import("../lib/libraryRecords.js");
  let general: { captureId: string; photoId: string };
  let wild: { captureId: string; photoId: string };

  const call = (method: "GET" | "POST" | "PATCH", route: string, payload?: unknown) =>
    app.inject({ method, url: route, payload: payload as object, cookies: { [cookieName]: TOKEN } });

  async function addCapture(domain: "wildlife" | "general", file: string) {
    const captureId = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, species_id, fingerprint, quality_rating, taken_at)
         VALUES ($1, $2, $3, gen_random_uuid()::text, 5, '2026-05-05T12:00:00Z') RETURNING id`,
        [USER, domain, domain === "wildlife" ? SPECIES : null],
      )
    ).rows[0].id;
    const photoId = (
      await db.query<{ id: string }>(
        `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, '/nowhere/d.webp', '/nowhere/t.webp') RETURNING id`,
        [captureId],
      )
    ).rows[0].id;
    await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [photoId, captureId]);
    writeFileSync(file, "x");
    await db.query(
      `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, user_id, content_hash, file_size)
       VALUES ($1, 'jpeg', 'path', $2, true, $3, gen_random_uuid()::text, 1)`,
      [captureId, file, USER],
    );
    return { captureId, photoId };
  }

  async function cleanup() {
    await db.query(`DELETE FROM trips WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM albums WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-general-photos-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    const { albumRoutes } = await import("./routes.js");
    const { captureTagRoutes } = await import("../captures/tags.js");
    const { captureVersionRoutes } = await import("../captures/versions.js");
    const { tripMembershipRoutes } = await import("../trips/membership.js");
    records = await import("../lib/libraryRecords.js");

    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'general-photos@test', 'x', '{wildlife,general}')`,
      [USER],
    );
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 976101, 'Generalis avis', 'General Test Bird', 'aves')`,
      [SPECIES],
    );
    tripFolder = path.join(dataDir, "Trips", "Coast");
    mkdirSync(tripFolder, { recursive: true });
    general = await addCapture("general", path.join(tripFolder, "IMG_general.jpg"));
    wild = await addCapture("wildlife", path.join(tripFolder, "IMG_wild.jpg"));

    app = Fastify();
    await app.register(cookie);
    for (const routes of [albumRoutes, captureTagRoutes, captureVersionRoutes, tripMembershipRoutes])
      await app.register(routes, { prefix: "/api" });
    await app.ready();
  });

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

  it("joins an album, counts in it and can be its cover", async () => {
    const album = (await call("POST", "/api/albums", { name: "Mixed" })).json();
    expect(
      (await call("POST", `/api/albums/${album.id}/captures`, { captureIds: [general.captureId] })).statusCode,
    ).toBe(200);
    const member = await db.query(`SELECT 1 FROM album_captures WHERE album_id = $1 AND capture_id = $2`, [
      album.id,
      general.captureId,
    ]);
    expect(member.rowCount).toBe(1);
    const listed = () =>
      call("GET", "/api/albums").then((r) => r.json().albums.find((a: { id: string }) => a.id === album.id));
    expect(await listed()).toMatchObject({ captureCount: 1, coverPhotoId: general.photoId });

    await call("POST", `/api/albums/${album.id}/captures`, { captureIds: [wild.captureId] });
    expect((await call("PATCH", `/api/albums/${album.id}`, { coverPhotoId: wild.photoId })).statusCode).toBe(200);
    expect(await listed()).toMatchObject({ captureCount: 2, coverPhotoId: wild.photoId });
    expect((await call("PATCH", `/api/albums/${album.id}`, { coverPhotoId: general.photoId })).statusCode).toBe(200);
    expect(await listed()).toMatchObject({ captureCount: 2, coverPhotoId: general.photoId });
  });

  it("can be tagged", async () => {
    expect((await call("PATCH", `/api/captures/${general.captureId}/tags`, { tags: ["harbour"] })).json()).toEqual({
      tags: ["harbour"],
    });
    expect((await call("GET", "/api/captures/tags/manage")).json().tags).toEqual([{ tag: "harbour", count: 1 }]);
  });

  it("joins a trip by date and is written to the trip's record", async () => {
    const trip = (
      await db.query<{ id: string }>(
        `INSERT INTO trips (user_id, name, source_folder, destination_folder, start_date, end_date)
         VALUES ($1, 'Coast', $2, $2, '2026-05-04', '2026-05-06') RETURNING id`,
        [USER, tripFolder],
      )
    ).rows[0].id;
    const matching = await call("POST", "/api/trips/matching", { captureIds: [general.captureId] });
    expect(matching.json().trips).toEqual([{ id: trip, name: "Coast", count: 1 }]);

    await db.query(`UPDATE captures_all SET trip_id = $1 WHERE id = $2`, [trip, general.captureId]);
    await records.saveTripRecords(USER);
    const file = JSON.parse(readFileSync(path.join(tripFolder, ".lifer", "trip.json"), "utf8"));
    expect(file.trips[trip].photos).toEqual(["IMG_general.jpg"]);
  });

  // Last: a linked version is hidden behind its group.
  it("is grouped as a version of another General photo, and never of a Wildlife one", async () => {
    const refused = await call("POST", `/api/captures/${general.captureId}/versions/link`, {
      groupCaptureId: wild.captureId,
    });
    expect(refused.statusCode).toBe(400);
    const other = await addCapture("general", path.join(tripFolder, "IMG_general_edit.jpg"));
    const link = await call("POST", `/api/captures/${general.captureId}/versions/link`, {
      groupCaptureId: other.captureId,
    });
    expect(link.json()).toEqual({ groupCaptureId: other.captureId });
    const group = (await call("GET", `/api/captures/${other.captureId}/versions`)).json();
    expect(group.versions.map((v: { captureId: string }) => v.captureId)).toContain(general.captureId);

    const split = await call("POST", `/api/captures/${general.captureId}/versions/split`);
    expect(split.statusCode).toBe(200);
    const hidden = await db.query(`SELECT hidden_at FROM captures_all WHERE id = $1`, [general.captureId]);
    expect(hidden.rows[0].hidden_at).toBeNull();
  });
});
