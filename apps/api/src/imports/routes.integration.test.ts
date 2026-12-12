// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The eBird import takes a multipart CSV, which its handler checks itself (there's no JSON body
// for a schema to describe), then imports it in the background: species seen and checklists kept.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000831";
const TOKEN = "lifer_test_imports_routes_831";
const SPECIES = "eeeeeeee-0000-4000-8000-00000000083a";
const BOUNDARY = "----lifer-test-boundary";

function csvForm(csv: string): string {
  return [
    `--${BOUNDARY}`,
    'Content-Disposition: form-data; name="file"; filename="MyEBirdData.csv"',
    "Content-Type: text/csv",
    "",
    csv,
    `--${BOUNDARY}--`,
    "",
  ].join("\r\n");
}

describe.skipIf(!url)("eBird CSV import", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let cookieName: string;
  let importRoutes: typeof import("./routes.js").importRoutes;
  let ebirdImportJob: typeof import("./routes.js").ebirdImportJob;

  const post = (payload: string, contentType: string) =>
    app.inject({
      method: "POST",
      url: "/api/imports/ebird-csv",
      payload,
      headers: { "content-type": contentType },
      cookies: { [cookieName]: TOKEN },
    });

  async function importAndWait(csv: string) {
    const res = await post(csvForm(csv), `multipart/form-data; boundary=${BOUNDARY}`);
    expect(res.statusCode).toBe(202);
    await ebirdImportJob(USER).settled();
    return (
      await app.inject({ method: "GET", url: "/api/imports/ebird-csv/status", cookies: { [cookieName]: TOKEN } })
    ).json();
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-imports-routes-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    ({ importRoutes, ebirdImportJob } = await import("./routes.js"));
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'imports-routes@test', 'x')`, [USER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class) VALUES ($1, 920831, 'Importus testus', 'Import Bird', 'aves')`,
      [SPECIES],
    );
    app = Fastify();
    await app.register(cookie);
    await app.register(multipart);
    await app.register(importRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
      await db.query(`DELETE FROM ebird_checklists WHERE user_id = $1`, [USER]);
      await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
      await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("refuses a CSV without a Scientific Name column", async () => {
    const res = await post(csvForm("Common Name,Count\nImport Bird,1"), `multipart/form-data; boundary=${BOUNDARY}`);
    expect([res.statusCode, res.json()]).toEqual([400, { error: 'CSV must have a "Scientific Name" column' }]);
  });

  it("marks the matched species as seen, and says when the file has no checklists", async () => {
    const status = await importAndWait(
      "Common Name,Scientific Name\nImport Bird,Importus testus\nNobody,Nonexistus nullus",
    );
    expect(status.error).toBeNull();
    expect(status.result).toEqual({
      totalRows: 2,
      uniqueSpecies: 2,
      matched: 1,
      alreadySeenOrCollected: 0,
      unmatched: 1,
      unmatchedNames: ["Nonexistus nullus"],
      addedSpeciesIds: [SPECIES],
      checklists: null,
      undone: null,
    });
    const row = await db.query(`SELECT state FROM user_species WHERE user_id = $1 AND species_id = $2`, [
      USER,
      SPECIES,
    ]);
    expect(row.rows).toEqual([{ state: "seen" }]);
  });

  it("keeps the checklists from the same upload", async () => {
    const csv = [
      "Submission ID,Common Name,Scientific Name,Date,Time,Location",
      "S100000001,Import Bird,Importus testus,2025-05-01,07:30 AM,Test Marsh",
      "S100000002,Import Bird,Importus testus,2025-05-02,08:00 AM,Test Marsh",
    ].join("\n");
    const status = await importAndWait(csv);
    expect(status.result).toMatchObject({ checklists: 2, alreadySeenOrCollected: 1, addedSpeciesIds: [] });
    const lists = await db.query(`SELECT sub_id FROM ebird_checklists WHERE user_id = $1 ORDER BY sub_id`, [USER]);
    expect(lists.rows.map((r) => r.sub_id)).toEqual(["S100000001", "S100000002"]);
  });

  it("reads quoted comments with commas and line breaks, and counts a subspecies group as its species", async () => {
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    const csv = [
      "Submission ID,Common Name,Scientific Name,Date,Time,Location,Checklist Comments",
      'S100000003,Import Bird (Group),Importus testus testus/alter,2025-05-03,07:30 AM,"Marsh, North","Windy, cold\nFoo bar,Nonexistus nullus"',
      "S100000003,duck sp.,Anas sp.,2025-05-03,07:30 AM,Marsh,",
    ].join("\n");
    const status = await importAndWait(csv);
    expect(status.result).toMatchObject({ totalRows: 2, uniqueSpecies: 1, matched: 1, unmatchedNames: [] });
  });

  it("undo clears only seen marks, never a collected species", async () => {
    const undo = (speciesIds: string[]) =>
      app.inject({
        method: "POST",
        url: "/api/imports/ebird-csv/undo",
        payload: { speciesIds },
        cookies: { [cookieName]: TOKEN },
      });
    await db.query(`UPDATE user_species SET state = 'collected' WHERE user_id = $1 AND species_id = $2`, [
      USER,
      SPECIES,
    ]);
    expect((await undo([SPECIES])).json()).toEqual({ removed: 0 });
    await db.query(`UPDATE user_species SET state = 'seen' WHERE user_id = $1 AND species_id = $2`, [USER, SPECIES]);
    expect((await undo([SPECIES])).json()).toEqual({ removed: 1 });
    // The result the page shows on return says it was undone.
    expect(ebirdImportJob(USER).status.result?.undone).toBe(1);
    const row = await db.query(`SELECT 1 FROM user_species WHERE user_id = $1 AND species_id = $2`, [USER, SPECIES]);
    expect(row.rowCount).toBe(0);
  });
});
