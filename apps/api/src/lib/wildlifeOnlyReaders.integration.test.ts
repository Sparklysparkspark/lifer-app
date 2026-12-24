// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// A photo outside Wildlife leaves iNaturalist's To send list, the collection state record, eBird
// matching and the life list exactly as they were.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000001101";
const SPECIES = "eeeeeeee-0000-4000-8000-000000001102";
const TRIP = "eeeeeeee-0000-4000-8000-000000001103";
const TOKEN = "lifer_test_wildlife_only_1101";
const CSV = [
  "Submission ID,Common Name,Scientific Name,Taxonomic Order,Count,State/Province,County,Location ID,Location,Latitude,Longitude,Date,Time,Protocol,Duration (Min),All Obs Reported",
  "S1101,Heron,Ardea herodias,1,1,BC,Metro,L1,Pond,49.1,-123.1,2024-05-01,07:30 AM,Traveling,60,1",
].join("\n");

describe.skipIf(!url)("readers that stay Wildlife-only", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let cookieName: string;

  const call = (method: "GET" | "POST", route: string, payload?: object) =>
    app.inject({ method, url: route, payload, cookies: { [cookieName]: TOKEN } });

  // A capture with a display photo, on the trip's day, in the checklist's place and time.
  const addCapture = async (fingerprint: string, domain: string, speciesId: string | null) => {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, species_id, domain, fingerprint, taken_at, trip_id, lat, lon)
       VALUES ($1, $2, $3, $4, '2024-05-01T07:40:00Z', $5, 49.1, -123.1) RETURNING id`,
      [USER, speciesId, domain, fingerprint, TRIP],
    );
    const p = await db.query<{ id: string }>(
      `INSERT INTO photos (capture_id, display_path, thumb_path, width, height)
       VALUES ($1, '/nowhere/d.webp', '/nowhere/t.webp', 2000, 1500) RETURNING id`,
      [c.rows[0].id],
    );
    await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [p.rows[0].id, c.rows[0].id]);
    return { captureId: c.rows[0].id, photoId: p.rows[0].id };
  };

  const snapshot = async () => {
    const { currentCollectionState } = await import("./collectionState.js");
    const match = (await call("POST", `/api/trips/${TRIP}/ebird-match`, { offsetMinutes: 0 })).json();
    const links = await db.query(
      `SELECT capture_id, sub_id, confirmed FROM capture_ebird_checklists WHERE user_id = $1 ORDER BY 1, 2`,
      [USER],
    );
    return {
      toSend: (await call("GET", "/api/inaturalist/import")).json(),
      state: await currentCollectionState(USER),
      ebird: { match, links: links.rows, trip: (await call("GET", `/api/trips/${TRIP}/ebird-checklists`)).json() },
      lifeList: (await call("GET", "/api/collection")).json(),
      count: (await call("GET", "/api/collection/count?taxon=")).json(),
    };
  };

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-wildlife-only-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    const { ebirdRoutes, saveChecklists } = await import("../integrations/ebird/routes.js");
    const { inaturalistRoutes } = await import("../inaturalist/routes.js");
    const { collectionRoutes } = await import("../collection/routes.js");
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'wildlife-only@test', 'x')`, [USER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class, inat_taxon_id)
       VALUES ($1, 921101, 'Ardea herodias', 'Great Blue Heron', 'aves', 4956)`,
      [SPECIES],
    );
    await db.query(
      `INSERT INTO trips (id, user_id, name, source_folder, destination_folder, start_date, end_date)
       VALUES ($1, $2, 'Pond', '/s', '/d', '2024-05-01', '2024-05-01')`,
      [TRIP, USER],
    );
    const heron = await addCapture("wildlife-only-heron", "wildlife", SPECIES);
    await db.query(
      `INSERT INTO user_species (user_id, species_id, state, first_collected, cover_photo_id)
       VALUES ($1, $2, 'collected', '2024-05-01', $3)`,
      [USER, SPECIES, heron.photoId],
    );
    await saveChecklists(USER, CSV);
    app = Fastify();
    await app.register(cookie);
    await app.register(ebirdRoutes, { prefix: "/api" });
    await app.register(inaturalistRoutes, { prefix: "/api" });
    await app.register(collectionRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
      await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("reads the same with a general photo in the library", async () => {
    const before = await snapshot();
    // The heron is on the To send list, on the life list and suggested for the checklist.
    expect(before.toSend.clusters).toHaveLength(1);
    expect(before.lifeList.items).toHaveLength(1);
    expect(before.ebird.links).toHaveLength(1);

    await addCapture("wildlife-only-general", "general", null);
    expect(await snapshot()).toEqual(before);
  });
});
