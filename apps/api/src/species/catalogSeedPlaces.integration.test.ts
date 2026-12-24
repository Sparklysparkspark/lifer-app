// Runs only with TEST_DATABASE_URL pointing at a disposable server: it creates and drops its own
// database there (named lifer_seed_places_test_*), since the first-boot seed needs an empty catalog.
// With Wildlife off, the first boot loads only the places from the seed.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { url, dbUrl, seedDir } = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  const seedDir = `${process.env.TMPDIR ?? "/tmp"}/lifer-seed-places-${process.pid}`;
  let dbUrl = "";
  if (url) {
    const u = new URL(url);
    u.pathname = `/lifer_seed_places_test_${process.pid}`;
    dbUrl = u.toString();
    // The app's pool and the bundled seed both point at this test's own copies.
    process.env.DATABASE_URL = dbUrl;
    process.env.LIFER_BUNDLED_CATALOG_SEED_DIR = seedDir;
  }
  return { url, dbUrl, seedDir };
});

import { pool as appPool } from "@lifer/core/db.js";
import {
  applyCatalogSeedFile,
  BUNDLED_SEED_FILE,
  getAppliedCatalogVersion,
  seedCatalogIfEmpty,
} from "./catalogSeedUpdate.js";
import { searchTowns } from "../places/gazetteer.js";

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../../packages/data-pipeline");
const SPECIES = "24100000-0000-4000-8000-0000000000a1";
const COUNTRY = "24100000-0000-4000-8000-0000000000b1";
const PROVINCE = "24100000-0000-4000-8000-0000000000b2";
const ZONE = "24100000-0000-4000-8000-0000000000c1";
const USER = "24100000-0000-4000-8000-0000000000d1";
const VERSION = 1_800_000_000_000;

function writeSeed(): void {
  const dump = [
    "COPY public.species (id, gbif_key, scientific_name, taxon_class) FROM stdin;",
    `${SPECIES}\t1\tArdea herodias\tAves`,
    "\\.",
    "COPY public.regions (id, name, parent_id) FROM stdin;",
    `${COUNTRY}\tTestland\t\\N`,
    `${PROVINCE}\tNorth Testland\t${COUNTRY}`,
    "\\.",
    "COPY public.sea_zones (id, name, wkt, bbox_min_lon, bbox_min_lat, bbox_max_lon, bbox_max_lat) FROM stdin;",
    `${ZONE}\tTest Sea\tPOLYGON((0 0,1 0,1 1,0 1,0 0))\t0\t0\t1\t1`,
    "\\.",
    "COPY public.gazetteer_places (geoname_id, name, ascii_name, lat, lon, population, feature_class, feature_code, country_code, country_region_id, province_region_id) FROM stdin;",
    `9241001\tPrince Testville\tPrince Testville\t53.9\t-122.7\t74000\tP\tPPL\tTL\t${COUNTRY}\t${PROVINCE}`,
    "\\.",
    "",
  ].join("\n");
  const seed = gzipSync(dump);
  writeFileSync(path.join(seedDir, BUNDLED_SEED_FILE), seed);
  const sha256 = createHash("sha256").update(seed).digest("hex");
  writeFileSync(path.join(seedDir, "catalog-manifest.json"), JSON.stringify({ version: VERSION, seed: { sha256 } }));
}

function migrate(): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", "tsx", "src/migrate.ts"],
      { cwd: migrationsDir, env: { ...process.env, DATABASE_URL: dbUrl }, timeout: 180_000 },
      (err, stdout, stderr) =>
        resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, output: stdout + stderr }),
    );
  });
}

describe.skipIf(!url)("first-boot seed with Wildlife off (fresh database)", () => {
  const admin = new pg.Pool({ connectionString: url }).on("error", () => {});
  const name = new URL(dbUrl || "postgres://x/none").pathname.slice(1);
  const count = async (table: string) => Number((await appPool.query(`SELECT count(*) FROM ${table}`)).rows[0].count);

  beforeAll(async () => {
    mkdirSync(seedDir, { recursive: true });
    writeSeed();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    const res = await migrate();
    expect(res.code, res.output).toBe(0);
  }, 240_000);

  afterAll(async () => {
    await appPool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
    rmSync(seedDir, { recursive: true, force: true });
  });

  it("loads regions, sea zones and towns (even after a boot that stopped part way), no species and no version, and town search works", async () => {
    await appPool.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'places@test', 'x', '{general}')`,
      [USER],
    );
    expect(await count("regions")).toBe(0);
    // A boot that quit after the regions-first pass committed: the next boot still loads the rest.
    const noProgress = { update: () => {}, throwIfCancelled: () => {} };
    await applyCatalogSeedFile(appPool, path.join(seedDir, BUNDLED_SEED_FILE), null, noProgress, ["regions"]);
    expect(await count("regions")).toBe(2);

    const result = await seedCatalogIfEmpty(appPool);
    expect(result.seeded).toBe(true);
    expect(await count("regions")).toBe(2);
    expect(await count("sea_zones")).toBe(1);
    expect(await count("gazetteer_places")).toBe(1);
    expect(await count("species")).toBe(0);
    expect(await getAppliedCatalogVersion(appPool)).toBeNull();

    const towns = await searchTowns("prince test", null, 5);
    expect(towns.map((t) => t.locality)).toEqual(["Prince Testville, North Testland, Testland"]);

    // The places are in, so the next boot has nothing to load.
    expect((await seedCatalogIfEmpty(appPool)).seeded).toBe(false);
  });
});
