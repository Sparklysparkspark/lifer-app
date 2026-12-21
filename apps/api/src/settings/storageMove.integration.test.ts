// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database:
//   TEST_DATABASE_URL=postgres://lifer:lifer@127.0.0.1:55470/lifer npx vitest run storageMove
// The relink after a library move, against real rows: every stored path under the old folder is
// rewritten, and nothing else (a sibling folder with the same prefix, files outside it).
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
});
// Never touch the real local settings file.
const settings = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("@lifer/core/localSettings.js", () => ({
  readLocalSettings: () => settings.current,
  writeLocalSettings: () => {},
}));

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000301";
const SPECIES = "eeeeeeee-0000-4000-8000-00000000030a";

describe.skipIf(!url)("storage move relink", () => {
  let db: pg.Pool;
  // Never created on disk: the recovery below only rewrites rows for these paths.
  const oldDir = path.join(os.tmpdir(), `lifer-relink-${process.pid}`, "Library");
  const newDir = path.join(os.tmpdir(), `lifer-relink-${process.pid}`, "Moved Library");
  const sibling = `${oldDir} 2`;
  let photoInside: string;
  let photoSibling: string;
  let refPhoto: string;
  let watchedBefore: unknown;

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM species_reference_photos WHERE species_id = $1`, [SPECIES]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'relink@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class, reference_display_path, reference_thumb_path)
       VALUES ($1, 920301, 'Testus relinkus', 'Relink Bird', 'aves', $2, $3)`,
      [SPECIES, `${oldDir}/ref/display.webp`, `${sibling}/ref/thumb.webp`],
    );
    refPhoto = (
      await db.query<{ id: string }>(
        `INSERT INTO species_reference_photos (species_id, photo_url, credit, license, display_path, thumb_path)
         VALUES ($1, 'https://example.org/p.jpg', 'someone', 'cc-by', $2, NULL) RETURNING id`,
        [SPECIES, `${oldDir}/reference/a.webp`],
      )
    ).rows[0].id;
    const capture = async (n: number) =>
      (
        await db.query<{ id: string }>(
          `INSERT INTO captures (user_id, species_id, fingerprint) VALUES ($1, $2, $3) RETURNING id`,
          [USER, SPECIES, `relink-${n}`],
        )
      ).rows[0].id;
    const c1 = await capture(1);
    const c2 = await capture(2);
    photoInside = (
      await db.query<{ id: string }>(
        `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, $2, $3) RETURNING id`,
        [c1, `${oldDir}/display/1.webp`, `${oldDir}/thumb/1.webp`],
      )
    ).rows[0].id;
    photoSibling = (
      await db.query<{ id: string }>(
        `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, $2, $3) RETURNING id`,
        [c2, `${sibling}/display/2.webp`, "/elsewhere/thumb/2.webp"],
      )
    ).rows[0].id;
    await db.query(
      `INSERT INTO originals (capture_id, user_id, kind, ref_type, ref, managed, content_hash, file_size) VALUES
         ($1, $3, 'jpeg', 'path', $4, true, 'h1', 1),
         ($1, $3, 'raw', 'path', $5, false, 'h2', 1),
         ($2, $3, 'jpeg', 'path', $6, false, 'h3', 1),
         ($2, $3, 'raw', 'path', $7, true, 'h4', 1)`,
      [
        c1,
        c2,
        USER,
        `${oldDir}/Birds/Osprey/a.jpg`,
        `${oldDir}/linked/b.cr3`,
        `${oldDir}/linked/d.jpg`,
        `${sibling}/Birds/c.cr3`,
      ],
    );

    await db.query(
      `INSERT INTO trips (user_id, name, source_folder, destination_folder) VALUES
         ($1, 'Inside', $2, $2), ($1, 'Outside', '/elsewhere/Trip', '/elsewhere/Trip')`,
      [USER, `${oldDir}/Trips/Costa Rica`],
    );
    watchedBefore = (await db.query(`SELECT value FROM install_settings WHERE key = 'watched_folders'`)).rows[0]?.value;
    await db.query(
      `INSERT INTO install_settings (key, value) VALUES ('watched_folders', $1::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [
        JSON.stringify([
          { path: `${oldDir}/Inbox`, enabled: true, userId: USER, signature: null },
          { path: "/elsewhere/Inbox", enabled: true, userId: USER, signature: null },
        ]),
      ],
    );

    settings.current = { migration: { from: oldDir, to: newDir, copied: true } };
    const { recoverInterruptedStorageMigration } = await import("./storageMove.js");
    await recoverInterruptedStorageMigration();
  });

  afterAll(async () => {
    if (!db) return;
    if (watchedBefore === undefined) await db.query(`DELETE FROM install_settings WHERE key = 'watched_folders'`);
    else
      await db.query(`UPDATE install_settings SET value = $1::jsonb WHERE key = 'watched_folders'`, [
        JSON.stringify(watchedBefore),
      ]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM species_reference_photos WHERE species_id = $1`, [SPECIES]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    await db.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
  });

  it("rewrites a photo's display and thumbnail paths under the old folder", async () => {
    const { rows } = await db.query(`SELECT display_path, thumb_path FROM photos WHERE id = $1`, [photoInside]);
    expect(rows[0]).toEqual({ display_path: `${newDir}/display/1.webp`, thumb_path: `${newDir}/thumb/1.webp` });
  });

  it("leaves a sibling folder that only shares the old folder's name as a prefix", async () => {
    const { rows } = await db.query(`SELECT display_path, thumb_path FROM photos WHERE id = $1`, [photoSibling]);
    expect(rows[0]).toEqual({ display_path: `${sibling}/display/2.webp`, thumb_path: "/elsewhere/thumb/2.webp" });
  });

  it("rewrites species and reference photo paths", async () => {
    const species = await db.query(`SELECT reference_display_path, reference_thumb_path FROM species WHERE id = $1`, [
      SPECIES,
    ]);
    expect(species.rows[0]).toEqual({
      reference_display_path: `${newDir}/ref/display.webp`,
      reference_thumb_path: `${sibling}/ref/thumb.webp`,
    });
    const ref = await db.query(`SELECT display_path, thumb_path FROM species_reference_photos WHERE id = $1`, [
      refPhoto,
    ]);
    expect(ref.rows[0]).toEqual({ display_path: `${newDir}/reference/a.webp`, thumb_path: null });
  });

  it("rewrites every original under the old folder, files imported in place from inside it too", async () => {
    const { rows } = await db.query<{ kind: string; ref: string }>(
      `SELECT o.kind, o.ref FROM originals o JOIN captures_all c ON c.id = o.capture_id WHERE c.user_id = $1 ORDER BY o.content_hash`,
      [USER],
    );
    expect(rows.map((r) => r.ref)).toEqual([
      `${newDir}/Birds/Osprey/a.jpg`,
      `${newDir}/linked/b.cr3`,
      `${newDir}/linked/d.jpg`,
      `${sibling}/Birds/c.cr3`,
    ]);
  });

  it("rewrites trip folders and watched folders inside the library", async () => {
    const trips = await db.query(
      `SELECT source_folder, destination_folder FROM trips WHERE user_id = $1 ORDER BY name`,
      [USER],
    );
    expect(trips.rows).toEqual([
      { source_folder: `${newDir}/Trips/Costa Rica`, destination_folder: `${newDir}/Trips/Costa Rica` },
      { source_folder: "/elsewhere/Trip", destination_folder: "/elsewhere/Trip" },
    ]);
    const watched = await db.query(`SELECT value FROM install_settings WHERE key = 'watched_folders'`);
    expect(watched.rows[0].value.map((f: { path: string }) => f.path)).toEqual([`${newDir}/Inbox`, "/elsewhere/Inbox"]);
  });

  it("rewrites paths stored with backslashes, as on Windows", async () => {
    // Absolute here too, so recovery accepts it; what matters is the backslash below it.
    const winOld = `${oldDir} Win`;
    const winNew = `${newDir} Win`;
    const c = (
      await db.query<{ id: string }>(
        `INSERT INTO captures (user_id, species_id, fingerprint) VALUES ($1, $2, 'relink-win') RETURNING id`,
        [USER, SPECIES],
      )
    ).rows[0].id;
    const photo = (
      await db.query<{ id: string }>(
        `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, $2, $2) RETURNING id`,
        [c, `${winOld}\\display\\9.webp`],
      )
    ).rows[0].id;
    await db.query(
      `INSERT INTO originals (capture_id, user_id, kind, ref_type, ref, managed, content_hash, file_size)
       VALUES ($1, $2, 'jpeg', 'path', $3, true, 'hw', 1)`,
      [c, USER, `${winOld}\\Birds\\a.jpg`],
    );
    await db.query(`INSERT INTO trips (user_id, name, source_folder, destination_folder) VALUES ($1, 'Win', $2, $2)`, [
      USER,
      `${winOld}\\Trips\\Kenya`,
    ]);
    settings.current = { migration: { from: winOld, to: winNew, copied: true } };
    const { recoverInterruptedStorageMigration } = await import("./storageMove.js");
    await recoverInterruptedStorageMigration();

    expect((await db.query(`SELECT display_path FROM photos WHERE id = $1`, [photo])).rows[0].display_path).toBe(
      `${winNew}\\display\\9.webp`,
    );
    expect((await db.query(`SELECT ref FROM originals WHERE capture_id = $1`, [c])).rows[0].ref).toBe(
      `${winNew}\\Birds\\a.jpg`,
    );
    expect(
      (await db.query(`SELECT source_folder FROM trips WHERE user_id = $1 AND name = 'Win'`, [USER])).rows[0]
        .source_folder,
    ).toBe(`${winNew}\\Trips\\Kenya`);
  });
});
