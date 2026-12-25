// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Applies a hand-built change set, then undoes it: Lifer's own values survive, and undo restores.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Group } from "./plan.js";
import type { ChangeSet, PhotoChange } from "./types.js";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000931";
const SPECIES = "eeeeeeee-0000-4000-8000-000000000932";
const ALL: Group[] = ["ratings", "flags", "keywords", "locations", "albums", "smartAlbums"];
const CATALOG = "/c/apply.lrcat";

describe.skipIf(!url)("applyChangeSet", () => {
  let db: pg.Pool;
  let dir: string;
  let mod: typeof import("./apply.js");
  let a: string;
  let b: string;
  const ctx = { signal: new AbortController().signal, update: () => {}, throwIfCancelled: () => {} };

  const photo = (captureId: string, over: Partial<PhotoChange>): PhotoChange => ({
    captureId,
    path: `/p/${captureId}.jpg`,
    rating: null,
    flag: null,
    label: null,
    keywords: [],
    keywordPaths: [],
    caption: null,
    lat: null,
    lon: null,
    takenAt: null,
    current: { rating: null, flag: null, lat: null, lon: null, tags: [] },
    ...over,
  });
  const row = async (id: string) =>
    (await db.query(`SELECT quality_rating, cull_verdict, tags, lat::float8 AS lat FROM captures WHERE id = $1`, [id]))
      .rows[0];

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "lifer-lr-apply-"));
    process.env.DATABASE_URL = url;
    process.env.APP_DATA_DIR = dir;
    db = new pg.Pool({ connectionString: url });
    mod = await import("./apply.js");
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'lrapply@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class) VALUES ($1, 915931, 'Lrapplia alba', 'Apply Heron', 'aves')`,
      [SPECIES],
    );
    const insert = async (fp: string, rating: number | null) =>
      (
        await db.query<{ id: string }>(
          `INSERT INTO captures_all (user_id, species_id, fingerprint, quality_rating, tags) VALUES ($1, $2, $3, $4, '{pond}') RETURNING id`,
          [USER, SPECIES, fp, rating],
        )
      ).rows[0].id;
    a = await insert("lra-1", null);
    b = await insert("lra-2", 2);
  });

  afterAll(async () => {
    if (db) {
      await db.query(`DELETE FROM install_settings WHERE key LIKE $1`, [`lightroom_albums:${USER}:%`]);
      await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
      await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes new values, keeps Lifer's own, makes albums, and undoes it all", async () => {
    await db.query(`INSERT INTO lightroom_catalogs (user_id, catalog_uuid, path) VALUES ($1, 'CAT-apply', $2)`, [
      USER,
      CATALOG,
    ]);
    const lr = (n: number) => ({
      imageUuid: `IMG-${n}`,
      catalogPath: `/lr/${n}.CR3`,
      touchedAt: null,
      keywordUuids: [],
    });
    const links = async () =>
      (
        await db.query(
          `SELECT capture_id, image_uuid, path FROM lightroom_photos WHERE user_id = $1 ORDER BY image_uuid`,
          [USER],
        )
      ).rows;
    const cs: ChangeSet = {
      catalogUuid: "CAT-apply",
      inBoth: [],
      photos: [
        photo(a, {
          rating: 4,
          flag: "pick",
          keywords: ["Heron", "Pond"],
          lat: 49.1,
          lon: -123.1,
          current: { rating: null, flag: null, lat: null, lon: null, tags: ["pond"] },
          lightroom: lr(1),
        }),
        photo(b, {
          rating: 5,
          current: { rating: 2, flag: null, lat: null, lon: null, tags: ["pond"] },
          lightroom: lr(2),
        }),
      ],
      albums: [
        { lrId: 1, albumId: null, name: "Herons", path: [], captureIds: [a, b], missing: 0, rules: null },
        {
          lrId: 2,
          albumId: null,
          name: "Good",
          path: [],
          captureIds: [],
          missing: 0,
          rules: { version: 2, query: { ratingMin: "4" } },
        },
      ],
      unmapped: [],
      notInLifer: [],
      addFolders: [],
      addFiles: null,
      noWildlife: 0,
      needSpecies: 0,
      needSpeciesFolders: [],
      total: 2,
    };
    const result = await mod.applyChangeSet(ctx, USER, CATALOG, cs, new Set(ALL), false);
    expect(result).toEqual({ photos: 1, albums: 2 });
    expect(await row(a)).toMatchObject({ quality_rating: 4, cull_verdict: "pick", tags: ["pond", "Heron"], lat: 49.1 });
    expect((await row(b)).quality_rating).toBe(2);
    const albums = await db.query(`SELECT name FROM albums WHERE user_id = $1 ORDER BY name`, [USER]);
    expect(albums.rows.map((r) => r.name)).toEqual(["Good", "Herons"]);
    expect(await mod.undoSummary(USER, CATALOG)).toMatchObject({ photos: 1, albums: 2 });
    expect(await links()).toEqual([
      { capture_id: a, image_uuid: "IMG-1", path: "/lr/1.CR3" },
      { capture_id: b, image_uuid: "IMG-2", path: "/lr/2.CR3" },
    ]);

    expect(await mod.undoImport(USER, CATALOG)).toBe(true);
    expect(await links()).toEqual([]);
    expect(await row(a)).toMatchObject({ quality_rating: null, cull_verdict: null, tags: ["pond"], lat: null });
    expect((await db.query(`SELECT 1 FROM albums WHERE user_id = $1`, [USER])).rowCount).toBe(0);
    expect(await mod.undoImport(USER, CATALOG)).toBe(false);
  });

  it("writes to a photo outside Wildlife, its files' metadata builds without a species, and undo restores it", async () => {
    const g = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, species_id, domain, fingerprint, tags) VALUES ($1, NULL, 'general', 'lra-g', '{pond}') RETURNING id`,
        [USER],
      )
    ).rows[0].id;
    // A file Lifer can't reach, so building its metadata runs without writing anything.
    await db.query(
      `INSERT INTO originals (user_id, capture_id, kind, ref_type, ref, managed, content_hash, file_size)
       VALUES ($1, $2, 'jpeg', 'path', '/nowhere/lra-g.jpg', true, 'lra-g', 1)`,
      [USER, g],
    );
    const general = async () =>
      (await db.query(`SELECT quality_rating, tags FROM captures_all WHERE id = $1`, [g])).rows[0];
    try {
      const cs: ChangeSet = {
        inBoth: [],
        photos: [
          photo(g, {
            rating: 3,
            keywords: ["Bridge"],
            current: { rating: null, flag: null, lat: null, lon: null, tags: ["pond"] },
          }),
        ],
        albums: [],
        unmapped: [],
        notInLifer: [],
        addFolders: [],
        addFiles: null,
        noWildlife: 0,
        needSpecies: 0,
        needSpeciesFolders: [],
        total: 1,
      };
      expect(await mod.applyChangeSet(ctx, USER, CATALOG, cs, new Set(ALL), false)).toEqual({ photos: 1, albums: 0 });
      expect(await general()).toEqual({ quality_rating: 3, tags: ["pond", "Bridge"] });
      const { captureWriteData } = await import("../../uploads/xmpSidecarSync.js");
      const write = await captureWriteData(USER, g, { linked: true });
      expect(write?.data).toMatchObject({ species: [], rating: 3, tags: ["pond", "Bridge"] });

      expect(await mod.undoImport(USER, CATALOG)).toBe(true);
      expect(await general()).toEqual({ quality_rating: null, tags: ["pond"] });
    } finally {
      await db.query(`DELETE FROM originals WHERE capture_id = $1`, [g]);
      await db.query(`DELETE FROM captures_all WHERE id = $1`, [g]);
    }
  });

  it("undoes every apply since the last undo, leaving what the user changed since", async () => {
    const cs = (over: Partial<ChangeSet>): ChangeSet => ({
      inBoth: [],
      photos: [],
      albums: [],
      unmapped: [],
      notInLifer: [],
      addFolders: [],
      addFiles: null,
      noWildlife: 0,
      needSpecies: 0,
      needSpeciesFolders: [],
      total: 1,
      ...over,
    });
    await mod.applyChangeSet(
      ctx,
      USER,
      CATALOG,
      cs({
        photos: [
          photo(a, {
            rating: 4,
            flag: "pick",
            keywords: ["Heron"],
            current: { rating: null, flag: null, lat: null, lon: null, tags: ["pond"] },
          }),
        ],
        albums: [
          { lrId: 1, albumId: null, name: "Herons", path: [], captureIds: [a], missing: 0, rules: null },
          { lrId: 2, albumId: null, name: "Egrets", path: [], captureIds: [a], missing: 0, rules: null },
        ],
      }),
      new Set(ALL),
      false,
    );
    // Applied again: its albums are there already, and nothing else changes.
    const herons = (
      await db.query<{ id: string }>(`SELECT id FROM albums WHERE user_id = $1 AND name = 'Herons'`, [USER])
    ).rows[0].id;
    expect(
      await mod.applyChangeSet(
        ctx,
        USER,
        CATALOG,
        cs({
          albums: [{ lrId: 1, albumId: herons, name: "Herons", path: [], captureIds: [a], missing: 0, rules: null }],
        }),
        new Set(ALL),
        false,
      ),
    ).toEqual({ photos: 0, albums: 0 });
    // The user's own edits since.
    await db.query(`UPDATE captures SET quality_rating = 1, tags = array_append(tags, 'mine') WHERE id = $1`, [a]);
    await db.query(`UPDATE albums SET name = 'My herons' WHERE user_id = $1 AND name = 'Herons'`, [USER]);

    expect(await mod.undoImport(USER, CATALOG)).toBe(true);
    expect(await row(a)).toMatchObject({ quality_rating: 1, cull_verdict: null, tags: ["pond", "mine"] });
    const albums = await db.query(`SELECT name FROM albums WHERE user_id = $1`, [USER]);
    expect(albums.rows.map((r) => r.name)).toEqual(["My herons"]);
    await db.query(`DELETE FROM albums WHERE user_id = $1`, [USER]);
    await db.query(`UPDATE captures SET quality_rating = NULL, tags = '{pond}' WHERE id = $1`, [a]);
  });

  it("adds photos imported since to an album an earlier import made, and undo takes out only those", async () => {
    const cs = (albumId: string | null, captureIds: string[]): ChangeSet => ({
      inBoth: [],
      photos: [],
      albums: [{ lrId: 1, albumId, name: "Kenya 2024", path: [], captureIds, missing: 0, rules: null }],
      unmapped: [],
      notInLifer: [],
      addFolders: [],
      addFiles: null,
      noWildlife: 0,
      needSpecies: 0,
      needSpeciesFolders: [],
      total: 2,
    });
    await mod.applyChangeSet(ctx, USER, CATALOG, cs(null, [a]), new Set(ALL), false);
    const kenya = (await db.query<{ id: string }>(`SELECT id FROM albums WHERE user_id = $1`, [USER])).rows[0].id;
    // Renamed by the user, so undo keeps the album itself.
    await db.query(`UPDATE albums SET name = 'Kenya' WHERE id = $1`, [kenya]);
    await mod.applyChangeSet(ctx, USER, CATALOG, cs(kenya, [a, b]), new Set(ALL), false);
    const members = async () =>
      (await db.query(`SELECT capture_id FROM album_captures WHERE album_id = $1`, [kenya])).rows
        .map((r) => r.capture_id as string)
        .sort();
    expect(await members()).toEqual([a, b].sort());

    expect(await mod.undoImport(USER, CATALOG)).toBe(true);
    expect(await members()).toEqual([a]);
    await db.query(`DELETE FROM albums WHERE user_id = $1`, [USER]);
  });

  it("undoes only the catalogue it's asked for", async () => {
    const other = CATALOG.replace(/\.lrcat$/, "-2.lrcat");
    const cs = (id: string, rating: number): ChangeSet => ({
      inBoth: [],
      photos: [photo(id, { rating, current: { rating: null, flag: null, lat: null, lon: null, tags: ["pond"] } })],
      albums: [],
      unmapped: [],
      notInLifer: [],
      addFolders: [],
      addFiles: null,
      noWildlife: 0,
      needSpecies: 0,
      needSpeciesFolders: [],
      total: 1,
    });
    await mod.applyChangeSet(ctx, USER, CATALOG, cs(a, 4), new Set<Group>(["ratings"]), false);
    await mod.applyChangeSet(ctx, USER, other, cs(b, 3), new Set<Group>(["ratings"]), false);
    // Letter case doesn't matter, as for the catalogue's other settings.
    expect(await mod.undoSummary(USER, other.toUpperCase())).toMatchObject({ photos: 1 });
    expect(await mod.undoImport(USER, other)).toBe(true);
    expect((await row(b)).quality_rating).toBeNull();
    expect((await row(a)).quality_rating).toBe(4);
    expect(await mod.undoImport(USER, other)).toBe(false);
    expect(await mod.undoImport(USER, CATALOG)).toBe(true);
    expect((await row(a)).quality_rating).toBeNull();
    await db.query(`UPDATE captures SET quality_rating = 2 WHERE id = $1`, [b]);
  });

  it("lets Lightroom win a conflict when asked", async () => {
    const cs: ChangeSet = {
      inBoth: [],
      photos: [photo(b, { rating: 5, current: { rating: 2, flag: null, lat: null, lon: null, tags: ["pond"] } })],
      albums: [],
      unmapped: [],
      notInLifer: [],
      addFolders: [],
      addFiles: null,
      noWildlife: 0,
      needSpecies: 0,
      needSpeciesFolders: [],
      total: 1,
    };
    await mod.applyChangeSet(ctx, USER, CATALOG, cs, new Set<Group>(["ratings"]), true);
    expect((await row(b)).quality_rating).toBe(5);
    await mod.undoImport(USER, CATALOG);
    expect((await row(b)).quality_rating).toBe(2);
  });
});
