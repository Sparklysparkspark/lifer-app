// Runs only with TEST_DATABASE_URL set: two scratch databases next to it, "here" (the library
// that stays) and "there" (the set-aside one merged in, opened read-only as the shell does).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SECRET_CONTEXT, SecretBox } from "../../lib/secretBox.js";
import { copyOrder, readSchema } from "./copyTables.js";
import { noteOnServer } from "./mergeCaptures.js";
import { COPIED, SKIPPED, unplannedTables } from "./mergePlan.js";
import { localDatabaseUrl, mergeSummary, runMerge, undoMerge, type MergeOptions } from "./mergeLibrary.js";

it("takes only a plain database URL on this computer", () => {
  expect(localDatabaseUrl("postgres://lifer@localhost:5433/lifer")).toBe(true);
  // Query parameters override the host and the read-only option, so none are taken.
  expect(localDatabaseUrl("postgres://localhost/lifer?host=db.example.com")).toBe(false);
  expect(localDatabaseUrl("postgres://localhost/lifer?options=-c%20default_transaction_read_only%3Doff")).toBe(false);
  expect(localDatabaseUrl("postgres://db.example.com/lifer")).toBe(false);
});

const url = process.env.TEST_DATABASE_URL;
const base = url ? new URL(url).pathname.slice(1) : "lifer_test";
const NAMES = { here: `${base}_merge_here`, there: `${base}_merge_there` };
const urlFor = (db: string) => {
  const u = new URL(url!);
  u.pathname = `/${db}`;
  return u.toString();
};
const MIGRATE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../packages/data-pipeline/src/migrate.ts",
);

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const H = { user: id(1), species: id(2), volume: id(3), album: id(4), trip: id(5), c1: id(11), c2: id(12), c3: id(13) };
const T = {
  user: id(101),
  species: id(102),
  custom: id(103),
  shared: id(104),
  only: id(105),
  album: id(106),
  trip: id(107),
  dup: id(111),
  trashed: id(112),
  onShared: id(113),
  onOnly: id(114),
  plain: id(115),
  wild: id(116),
};
const HERE_DATA = "/tmp/merge-here/app-data";
const THERE_DATA = "/tmp/merge-there/app-data";

describe.skipIf(!url)("library merge", () => {
  let here: pg.Pool;
  let there: pg.Pool;
  let thereRo: pg.Pool;
  let keys: string;
  let hereBox: SecretBox;
  let thereBox: SecretBox;

  const options = (): MergeOptions => ({
    source: thereRo,
    target: here,
    targetUser: H.user,
    sourceAppData: THERE_DATA,
    sourceBox: thereBox,
    targetAppData: HERE_DATA,
    targetBox: hereBox,
  });

  async function capture(db: pg.Pool, n: string, user: string, fp: string, extra: Record<string, unknown> = {}) {
    const cols = { id: n, user_id: user, fingerprint: fp, domain: "general", ...extra };
    await db.query(
      `INSERT INTO captures_all (${Object.keys(cols).join(", ")}) VALUES (${Object.keys(cols)
        .map((_, i) => `$${i + 1}`)
        .join(", ")})`,
      Object.values(cols),
    );
    const data = db === here ? HERE_DATA : THERE_DATA;
    const photo = (
      await db.query<{ id: string }>(
        `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, $2, $3) RETURNING id`,
        [n, `${data}/display/${n}.jpg`, `${data}/thumb/${n}.jpg`],
      )
    ).rows[0].id;
    await db.query(`UPDATE captures_all SET current_photo_id = $2 WHERE id = $1`, [n, photo]);
    await db.query(
      `INSERT INTO capture_embeddings (capture_id, embedding, model_version) VALUES ($1, '{0.25,-1.5}', 'v')`,
      [n],
    );
    return photo;
  }

  async function original(db: pg.Pool, capture: string, volume: string | null, file: string) {
    await db.query(
      `INSERT INTO originals (capture_id, user_id, kind, ref_type, ref, managed, content_hash, file_size, volume_id)
       VALUES ($1, (SELECT user_id FROM captures_all WHERE id = $1), 'jpeg', 'path', $2, false, $3, 10, $4)`,
      [capture, `/Volumes/Archive A/Family Trips/${file}`, `hash-${file}`, volume],
    );
  }

  async function wipe(db: pg.Pool) {
    await db.query(
      `TRUNCATE users, species, storage_volumes, install_settings, library_merge_log, sync_tombstones CASCADE`,
    );
  }

  async function seedHere() {
    await wipe(here);
    await here.query(`INSERT INTO install_settings (key, value) VALUES ('instance_id', '"here-instance"')`);
    await here.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'here@test', 'x')`, [H.user]);
    await here.query(
      `INSERT INTO species (id, scientific_name, common_name, taxon_class, gbif_key) VALUES ($1, 'Ardea herodias', 'Great Blue Heron', 'aves', 1001)`,
      [H.species],
    );
    await here.query(
      `INSERT INTO storage_volumes (id, user_id, label, platform_volume_id, last_known_mount_path, kind, is_default)
       VALUES ($1, $2, 'Archive A', 'VOL-SHARED', '/Volumes/Archive A', 'drive', true)`,
      [H.volume, H.user],
    );
    await here.query(
      `INSERT INTO trips (id, user_id, name, source_folder, destination_folder) VALUES ($1, $2, 'Spring', '', '')`,
      [H.trip, H.user],
    );
    const wild = { domain: "wildlife", species_id: H.species };
    await capture(here, H.c1, H.user, "fp-dup", {
      ...wild,
      quality_rating: 2,
      tags: ["heron"],
      updated_at: "2026-01-01T00:00:00Z",
    });
    await capture(here, H.c2, H.user, "fp-h2", wild);
    await capture(here, H.c3, H.user, "fp-h3", wild);
    // Back-dated after the photo was set, which stamped it now.
    await here.query(`UPDATE captures_all SET updated_at = '2026-01-01T00:00:00Z' WHERE id = $1`, [H.c1]);
    await here.query(`INSERT INTO albums (id, user_id, name) VALUES ($1, $2, 'Birds')`, [H.album, H.user]);
    await here.query(`INSERT INTO album_captures (album_id, capture_id) VALUES ($1, $2)`, [H.album, H.c1]);
    await here.query(
      `INSERT INTO user_species (user_id, species_id, state, first_collected) VALUES ($1, $2, 'collected', '2026-01-01')`,
      [H.user, H.species],
    );
  }

  async function seedThere() {
    await wipe(there);
    await there.query(`INSERT INTO install_settings (key, value) VALUES ('instance_id', '"there-instance"')`);
    await there.query(
      `INSERT INTO users (id, email, password_hash, modes, mode_filing_rules)
       VALUES ($1, 'there@test', 'x', '{general}', '{"general": {"layout": "date"}}')`,
      [T.user],
    );
    // The same catalog species under another id, and an entry the person named themselves.
    await there.query(
      `INSERT INTO species (id, scientific_name, common_name, taxon_class, gbif_key) VALUES ($1, 'Ardea herodias', 'Great Blue Heron', 'aves', 1001)`,
      [T.species],
    );
    await there.query(
      `INSERT INTO species (id, scientific_name, common_name, taxon_class, gbif_key, kind, owner_user_id)
       VALUES ($1, 'Backyard mystery bird', 'Backyard mystery bird', 'aves', -10000000001, 'custom', $2)`,
      [T.custom, T.user],
    );
    await there.query(
      `INSERT INTO storage_volumes (id, user_id, label, platform_volume_id, last_known_mount_path, kind, is_default) VALUES
       ($1, $3, 'Archive A', 'VOL-SHARED', '/Volumes/Archive A', 'drive', true),
       ($2, $3, 'Travel B', 'VOL-ONLY-THERE', '/Volumes/Travel B', 'drive', false)`,
      [T.shared, T.only, T.user],
    );
    await there.query(
      `INSERT INTO trips (id, user_id, name, source_folder, destination_folder) VALUES ($1, $2, 'Spring', '', '')`,
      [T.trip, T.user],
    );
    const dupPhoto = await capture(there, T.dup, T.user, "fp-dup", {
      quality_rating: 5,
      tags: ["bird", "park"],
      trip_id: T.trip,
    });
    await there.query(`UPDATE captures_all SET updated_at = '2026-06-01T00:00:00Z' WHERE id = $1`, [T.dup]);
    await capture(there, T.trashed, T.user, "fp-trashed", { deleted_at: "2026-05-01T00:00:00Z" });
    await capture(there, T.onShared, T.user, "fp-shared");
    await capture(there, T.onOnly, T.user, "fp-only");
    await capture(there, T.plain, T.user, "fp-plain");
    await capture(there, T.wild, T.user, "fp-wild", { domain: "wildlife", species_id: T.custom });
    await original(there, T.onShared, T.shared, "shared.jpg");
    await original(there, T.onOnly, T.only, "only.jpg");
    await original(there, T.dup, T.shared, "dup.jpg");
    await there.query(
      `INSERT INTO capture_tag_sources (capture_id, user_id, tag, source, state) VALUES ($1, $2, 'park', 'manual', 'confirmed')`,
      [T.dup, T.user],
    );
    await there.query(`INSERT INTO albums (id, user_id, name, cover_photo_id) VALUES ($1, $2, 'birds', $3)`, [
      T.album,
      T.user,
      dupPhoto,
    ]);
    await there.query(`INSERT INTO album_captures (album_id, capture_id) VALUES ($1, $2), ($1, $3)`, [
      T.album,
      T.dup,
      T.plain,
    ]);
    await there.query(
      `INSERT INTO user_inaturalist_accounts (user_id, access_token, inat_user_id, inat_username) VALUES ($1, $2, '7', 'there')`,
      [T.user, thereBox.encrypt("tok-123", SECRET_CONTEXT.inatAccessToken)],
    );
    await there.query(
      `INSERT INTO user_species (user_id, species_id, state, updated_at) VALUES ($1, $2, 'seen', '2026-06-01T00:00:00Z')`,
      [T.user, T.species],
    );
    await there.query(
      `INSERT INTO api_keys (user_id, name, key_hash, permissions, plugin_id) VALUES ($1, 'Lightroom Classic', 'hash-lr', '{}', 'com.lifer.lightroom')`,
      [T.user],
    );
  }

  // Row counts of every table, the merge's comparison of one library state with another.
  async function counts(db: pg.Pool): Promise<Record<string, number>> {
    const tables = (
      await db.query<{ t: string }>(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)
    ).rows;
    const out: Record<string, number> = {};
    for (const { t } of tables) out[t] = Number((await db.query(`SELECT count(*) FROM "${t}"`)).rows[0].count);
    return out;
  }

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    for (const db of Object.values(NAMES)) {
      const exists = await admin.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [db]);
      if (exists.rowCount === 0) await admin.query(`CREATE DATABASE ${db}`);
      execFileSync(process.execPath, ["--import", "tsx", MIGRATE], {
        env: { ...process.env, DATABASE_URL: urlFor(db) },
        stdio: "ignore",
      });
    }
    await admin.end();
    here = new pg.Pool({ connectionString: urlFor(NAMES.here) });
    there = new pg.Pool({ connectionString: urlFor(NAMES.there) });
    thereRo = new pg.Pool({ connectionString: urlFor(NAMES.there), options: "-c default_transaction_read_only=on" });
    keys = mkdtempSync(path.join(os.tmpdir(), "lifer-merge-keys-"));
    hereBox = new SecretBox(path.join(keys, "here"));
    thereBox = new SecretBox(path.join(keys, "there"));
  }, 180_000);

  afterAll(async () => {
    await here?.end();
    await there?.end();
    await thereRo?.end();
    if (keys) rmSync(keys, { recursive: true, force: true });
  });

  it("plans every table: copied or skipped, never both", async () => {
    const tables = [...(await readSchema(here)).keys()];
    expect(unplannedTables(tables)).toEqual([]);
    expect(Object.keys(COPIED).filter((t) => t in SKIPPED)).toEqual([]);
    // Only a real cycle is broken: an original waits for its photo rather than coming in without one.
    const schema = await readSchema(here);
    const { order, deferred } = copyOrder(
      schema,
      Object.keys(COPIED).filter((t) => schema.has(t)),
    );
    expect(order.indexOf("originals")).toBeGreaterThan(order.indexOf("captures_all"));
    expect([...deferred.keys()].sort()).toEqual(["captures_all", "trips"]);
  });

  it("merges the other library: photos in both kept once, nothing lost", async () => {
    await seedHere();
    await seedThere();
    const sourceBefore = await counts(there);

    const summary = await runMerge(options());

    expect(await counts(there)).toEqual(sourceBefore);
    const photos = await here.query(`SELECT id, deleted_at FROM captures_all ORDER BY id`);
    expect(photos.rows.map((r) => r.id)).toEqual([H.c1, H.c2, H.c3, T.trashed, T.onShared, T.onOnly, T.plain, T.wild]);
    expect(photos.rows.filter((r) => r.deleted_at).map((r) => r.id)).toEqual([T.trashed]);

    // The photo in both: the newer edit (there) wins, its species stays, tags from both, the trip comes along.
    const dup = (await here.query(`SELECT * FROM captures_all WHERE id = $1`, [H.c1])).rows[0];
    expect(dup).toMatchObject({ quality_rating: 5, domain: "wildlife", species_id: H.species, trip_id: T.trip });
    expect([...dup.tags].sort()).toEqual(["bird", "heron", "park"]);
    expect((await here.query(`SELECT count(*)::int AS n FROM photos WHERE capture_id = $1`, [H.c1])).rows[0].n).toBe(1);
    expect(
      (await here.query(`SELECT tag FROM capture_tag_sources WHERE capture_id = $1`, [H.c1])).rows.map((r) => r.tag),
    ).toEqual(["park"]);

    // Both same-named albums and trips stay; the merged album holds the photo here.
    const albums = await here.query(`SELECT id, name, cover_photo_id FROM albums ORDER BY name`);
    expect(albums.rows.map((r) => r.name)).toEqual(["Birds", "birds"]);
    expect(albums.rows[1].cover_photo_id).toBe(dup.current_photo_id);
    expect(
      (await here.query(`SELECT capture_id FROM album_captures WHERE album_id = $1 ORDER BY 1`, [T.album])).rows.map(
        (r) => r.capture_id,
      ),
    ).toEqual([H.c1, T.plain]);
    expect(summary.keptBoth).toEqual([
      { kind: "album", name: "birds" },
      { kind: "trip", name: "Spring" },
    ]);

    // Drives: the shared one maps, the new one is added and isn't the default.
    const volumes = await here.query(`SELECT id, is_default FROM storage_volumes ORDER BY platform_volume_id`);
    expect(volumes.rows).toEqual([
      { id: T.only, is_default: false },
      { id: H.volume, is_default: true },
    ]);
    const originals = await here.query(`SELECT capture_id, volume_id FROM originals ORDER BY capture_id`);
    expect(originals.rows).toEqual([
      { capture_id: H.c1, volume_id: H.volume },
      { capture_id: T.onShared, volume_id: H.volume },
      { capture_id: T.onOnly, volume_id: T.only },
    ]);

    // The custom species came over with a key of its own; the catalog one mapped by name.
    const wild = (
      await here.query(
        `SELECT s.scientific_name, s.gbif_key FROM captures_all c JOIN species s ON s.id = c.species_id WHERE c.id = $1`,
        [T.wild],
      )
    ).rows[0];
    expect(wild.scientific_name).toBe("Backyard mystery bird");
    expect(
      (await here.query(`SELECT count(*)::int AS n FROM species WHERE scientific_name = 'Ardea herodias'`)).rows[0].n,
    ).toBe(1);
    // A photographed species is never marked back to only seen.
    expect((await here.query(`SELECT state FROM user_species WHERE species_id = $1`, [H.species])).rows[0].state).toBe(
      "collected",
    );

    // The iNaturalist token reads with this library's key; no path points into the other app data.
    const token = (await here.query(`SELECT access_token FROM user_inaturalist_accounts WHERE user_id = $1`, [H.user]))
      .rows[0];
    expect(hereBox.decrypt(token.access_token, SECRET_CONTEXT.inatAccessToken)).toBe("tok-123");
    const leftover = await here.query(
      `SELECT count(*)::int AS n FROM photos WHERE starts_with(display_path, $1) OR starts_with(thumb_path, $1)`,
      [THERE_DATA],
    );
    expect(leftover.rows[0].n).toBe(0);
    expect(
      (await here.query(`SELECT embedding FROM capture_embeddings WHERE capture_id = $1`, [T.plain])).rows[0].embedding,
    ).toEqual([0.25, -1.5]);
    // Merged photos go to a linked server on the next push.
    expect(
      (
        await here.query(
          `SELECT count(*)::int AS n FROM captures_all WHERE id = $1 AND origin = 'local' AND pushed_at IS NULL`,
          [T.plain],
        )
      ).rows[0].n,
    ).toBe(1);

    expect(summary).toMatchObject({ added: 5, alreadyThere: 1, reconnect: ["Lightroom Classic"], secretsDropped: 0 });
    const person = (await here.query(`SELECT modes, mode_filing_rules FROM users WHERE id = $1`, [H.user])).rows[0];
    expect(person.modes).toContain("general");
    expect(person.mode_filing_rules).toMatchObject({ general: { layout: "date" } });

    // A second run adds nothing.
    const after = await counts(here);
    await runMerge(options());
    expect(await counts(here)).toEqual(after);
  });

  it("stopped at any point and run again, ends exactly as one uninterrupted run", async () => {
    await seedHere();
    await seedThere();
    let calls = 0;
    await runMerge(options(), { update: () => {}, throwIfCancelled: () => void calls++ });
    const whole = await counts(here);
    const dup = (await here.query(`SELECT quality_rating, tags, trip_id FROM captures_all WHERE id = $1`, [H.c1]))
      .rows[0];

    for (const stopAt of [1, Math.floor(calls / 4), Math.floor(calls / 2), calls - 2]) {
      await seedHere();
      let n = 0;
      await expect(
        runMerge(options(), {
          update: () => {},
          throwIfCancelled: () => {
            if (++n === stopAt) throw new Error("stopped");
          },
        }),
      ).rejects.toThrow("stopped");
      await runMerge(options());
      expect(await counts(here), `stopped at ${stopAt} of ${calls}`).toEqual(whole);
      expect(
        (await here.query(`SELECT quality_rating, tags, trip_id FROM captures_all WHERE id = $1`, [H.c1])).rows[0],
      ).toEqual(dup);
    }
    // Nine merges in a row: well past the default 5 s on a busy machine.
  }, 60_000);

  it("leaves out a secret it can't read, and says to connect again", async () => {
    await seedHere();
    await seedThere();
    await runMerge({ ...options(), sourceBox: new SecretBox(path.join(keys, "missing")) });
    expect((await here.query(`SELECT count(*)::int AS n FROM user_inaturalist_accounts`)).rows[0].n).toBe(0);
    expect(await mergeSummary(here)).toMatchObject({
      secretsDropped: 1,
      reconnect: ["Lightroom Classic", "iNaturalist"],
    });
  });

  it("keeps this library's own iNaturalist account and Immich link, and lists the other's to connect again", async () => {
    await seedHere();
    await seedThere();
    const immich = `INSERT INTO immich_links (user_id, server_url, api_key, server_version) VALUES ($1, $2, 'key', '1.0')`;
    await here.query(immich, [H.user, "http://immich-here.local"]);
    await there.query(immich, [T.user, "http://immich-there.local"]);
    await here.query(
      `INSERT INTO user_inaturalist_accounts (user_id, access_token, inat_user_id, inat_username) VALUES ($1, 'tok-here', '9', 'here')`,
      [H.user],
    );
    await runMerge(options());
    await runMerge(options());
    expect((await here.query(`SELECT server_url FROM immich_links`)).rows).toEqual([
      { server_url: "http://immich-here.local" },
    ]);
    expect((await here.query(`SELECT inat_username FROM user_inaturalist_accounts`)).rows).toEqual([
      { inat_username: "here" },
    ]);
    const left = await here.query(
      `SELECT table_name, detail->>'app' AS app FROM library_merge_log WHERE detail ? 'app' ORDER BY 1`,
    );
    expect(left.rows).toEqual([
      { table_name: "immich_links", app: "Immich" },
      { table_name: "user_inaturalist_accounts", app: "iNaturalist" },
    ]);
    expect((await mergeSummary(here))?.reconnect).toEqual(["Lightroom Classic", "Immich", "iNaturalist"]);
  });

  it("undoes a merge: changed rows back as they were, added rows gone", async () => {
    await seedHere();
    const before = await counts(here);
    const dupBefore = (
      await here.query(`SELECT quality_rating, tags, trip_id, domain FROM captures_all WHERE id = $1`, [H.c1])
    ).rows[0];
    await seedThere();
    await runMerge(options());
    const result = await undoMerge(here);
    expect(result.keptChanged).toBe(0);
    const after = await counts(here);
    for (const t of ["library_merge_log", "install_settings", "sync_tombstones"]) {
      delete before[t];
      delete after[t];
    }
    expect(after).toEqual(before);
    expect(
      (await here.query(`SELECT quality_rating, tags, trip_id, domain FROM captures_all WHERE id = $1`, [H.c1]))
        .rows[0],
    ).toEqual(dupBefore);
    await expect(runMerge(options())).rejects.toThrow("undone");
  });

  it("undo on a library linked to a server sticks there, and never deletes what the server had before", async () => {
    const run = async (sameServer: boolean) => {
      await seedHere();
      await seedThere();
      await here.query(`INSERT INTO install_settings (key, value) VALUES ('sync_instance', '"nas"')`);
      if (sameServer) await there.query(`INSERT INTO install_settings (key, value) VALUES ('sync_instance', '"nas"')`);
      await runMerge(options());
      // The next push: the photo in both with the merged version, then the photos and album it added:
      // one uploaded as new, one the server already had (a duplicate), one it knew by id; one never sent.
      const pushed = `UPDATE captures_all SET pushed_at = updated_at, remote_id = $2, remote_updated_at = '2026-07-01Z' WHERE id = $1`;
      await here.query(pushed, [H.c1, null]);
      await here.query(pushed, [T.plain, id(901)]);
      await here.query(pushed, [T.onShared, id(902)]);
      await noteOnServer(here, T.onShared);
      await here.query(pushed, [T.onOnly, null]);
      await here.query(`UPDATE albums SET pushed_at = updated_at WHERE id = $1`, [T.album]);
      await undoMerge(here);
      const c1 = (
        await here.query(
          `SELECT quality_rating, remote_updated_at, updated_at > pushed_at AS due FROM captures_all WHERE id = $1`,
          [H.c1],
        )
      ).rows[0];
      // Back as it was, due to push, and based on the server's merged version so the push isn't refused.
      expect(c1).toEqual({ quality_rating: 2, remote_updated_at: new Date("2026-07-01Z"), due: true });
      return (await here.query(`SELECT kind, ref FROM sync_tombstones ORDER BY kind, ref`)).rows;
    };
    expect(await run(false)).toEqual([
      { kind: "album", ref: T.album },
      { kind: "capture", ref: id(901) },
    ]);
    // The other library was on this server too: an album it added may have been there already.
    expect(await run(true)).toEqual([{ kind: "capture", ref: id(901) }]);
  });

  it("a publish destination from the other library waits for its check before sending anything here", async () => {
    await seedHere();
    await seedThere();
    await there.query(
      `INSERT INTO publish_destinations (user_id, kind, name, config, confirmed_at)
       VALUES ($1, 'folder', 'Everything', '{"path": "/Volumes/Archive A/Published"}', now())`,
      [T.user],
    );
    await runMerge(options());
    const dest = (await here.query(`SELECT confirmed_at FROM publish_destinations WHERE name = 'Everything'`)).rows;
    expect(dest).toEqual([{ confirmed_at: null }]);
  });

  it("never moves a file of a photo here for a move the other library had waiting", async () => {
    await seedHere();
    await seedThere();
    await original(here, H.c1, H.volume, "dup-here.jpg");
    await there.query(
      `INSERT INTO filing_queue (user_id, original_id, volume_id, action, filing_kind)
       SELECT user_id, id, $2, 'move', 'original' FROM originals WHERE capture_id = ANY($1::uuid[])`,
      [[T.dup, T.onShared], T.only],
    );
    await runMerge(options());
    const queued = await here.query(
      `SELECT o.capture_id FROM filing_queue f JOIN originals o ON o.id = f.original_id ORDER BY 1`,
    );
    expect(queued.rows.map((r) => r.capture_id)).toEqual([T.onShared]);
    expect(
      (
        await here.query(
          `SELECT count(*)::int AS n FROM library_merge_log WHERE table_name = 'filing_queue' AND action = 'dropped'`,
        )
      ).rows[0].n,
    ).toBe(1);
  });

  it("undo keeps what the person built on the merge since", async () => {
    await seedHere();
    await seedThere();
    await runMerge(options());
    // Their own photo into the merged album; an edit to the photo in both, which holds the merged trip.
    await here.query(`INSERT INTO album_captures (album_id, capture_id) VALUES ($1, $2)`, [T.album, H.c2]);
    await here.query(`UPDATE captures_all SET quality_rating = 1 WHERE id = $1`, [H.c1]);
    await undoMerge(here);
    expect(
      (await here.query(`SELECT capture_id FROM album_captures WHERE album_id = $1 ORDER BY 1`, [T.album])).rows.map(
        (r) => r.capture_id,
      ),
    ).toEqual([H.c1, H.c2]);
    expect((await here.query(`SELECT trip_id FROM captures_all WHERE id = $1`, [H.c1])).rows[0].trip_id).toBe(T.trip);
    // Nothing else of the merge stays: its photos go, the one in the kept album too.
    expect((await here.query(`SELECT id FROM captures_all ORDER BY id`)).rows.map((r) => r.id)).toEqual([
      H.c1,
      H.c2,
      H.c3,
    ]);
  });

  it("undo takes back the modes it added, and a refused merge adds none", async () => {
    await seedHere();
    const person = `SELECT modes, mode_filing_rules FROM users WHERE id = '${H.user}'`;
    const before = (await here.query(person)).rows[0];
    await seedThere();
    await runMerge(options());
    expect((await here.query(person)).rows[0].modes).toContain("general");
    await undoMerge(here);
    expect((await here.query(person)).rows[0]).toEqual(before);
    await expect(runMerge(options())).rejects.toThrow("undone");
    expect((await here.query(person)).rows[0]).toEqual(before);
  });

  it("refuses to merge a library into itself", async () => {
    await seedHere();
    await seedThere();
    await expect(runMerge({ ...options(), source: here })).rejects.toThrow("already here");
  });

  // MERGE_SCALE=100000 for the timing at scale; off by default.
  it.skipIf(!process.env.MERGE_SCALE)(
    "merges a large library in good time",
    async () => {
      const n = Number(process.env.MERGE_SCALE);
      await seedHere();
      await seedThere();
      // Half as many photos here, a tenth of them also there.
      for (const [db, user, count, prefix] of [
        [there, T.user, n, "there"],
        [here, H.user, n / 2, "here"],
      ] as const) {
        await db.query(
          `WITH c AS (INSERT INTO captures_all (user_id, fingerprint, domain, tags, quality_rating, taken_at)
             SELECT $1, CASE WHEN i % 10 = 0 THEN 'shared-' || i ELSE $3 || '-' || i END, 'general', ARRAY['t' || (i % 50)],
               1 + i % 5, now() - i * interval '1 minute'
             FROM generate_series(1, $2::int) i RETURNING id),
           p AS (INSERT INTO photos (capture_id, display_path, thumb_path)
             SELECT id, $4 || '/display/' || id || '.jpg', $4 || '/thumb/' || id || '.jpg' FROM c RETURNING id, capture_id),
           o AS (INSERT INTO originals (capture_id, user_id, kind, ref_type, ref, managed, content_hash, file_size)
             SELECT id, $1, 'jpeg', 'path', '/Volumes/Archive A/Family Trips/' || id || '.jpg', false, md5(id::text), 1000 FROM c)
           INSERT INTO capture_embeddings (capture_id, embedding, model_version)
             SELECT id, ARRAY(SELECT random()::real FROM generate_series(1, 64)), 'v' FROM c`,
          [user, count, prefix, db === here ? HERE_DATA : THERE_DATA],
        );
        await db.query(`UPDATE captures_all c SET current_photo_id = p.id FROM photos p WHERE p.capture_id = c.id`);
      }
      const started = Date.now();
      const summary = await runMerge(options());
      const seconds = (Date.now() - started) / 1000;
      console.log(`[merge scale] ${n} photos there, ${n / 2} here: ${seconds.toFixed(1)} s`, summary);
      expect(summary.alreadyThere).toBe(n / 20 + 1);
      expect(seconds).toBeLessThan(600);
      const undoStarted = Date.now();
      await undoMerge(here);
      console.log(`[merge scale] undo: ${((Date.now() - undoStarted) / 1000).toFixed(1)} s`);
    },
    1_800_000,
  );
});
