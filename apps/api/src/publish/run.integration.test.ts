// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The publish engine against a fake destination: each due moment goes once, changes go again,
// nothing that shouldn't leave does, and a stopped run never claims a send it didn't make.
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { ExifTool } from "exiftool-vendored";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PublishAdapter, PublishDestination } from "./destination.js";

const url = process.env.TEST_DATABASE_URL;
const OWNER = "eeeeeeee-0000-4000-8000-000000000a01";
const BIG = "eeeeeeee-0000-4000-8000-000000000a02";
const SPECIES = ["eeeeeeee-0000-4000-8000-000000000a11", "eeeeeeee-0000-4000-8000-000000000a12"];
const SENSITIVE = "eeeeeeee-0000-4000-8000-000000000a13";
const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/core/src/species/__fixtures__/on-device-parity/photos",
);

function fakeAdapter() {
  const store = new Map<string, string>(); // ref -> SHA-1
  const sent: string[] = [];
  const retired: string[] = [];
  const gps = new Map<string, unknown>();
  const inPlace = new Map<string, boolean>(); // whether the last send could replace its old copy
  const state = { up: true, onSend: null as null | (() => void) };
  const adapter: PublishAdapter = {
    reachable: async () => (state.up ? { ok: true } : { ok: false, reason: "The folder's drive is asleep" }),
    existing: async (items) => {
      const out = new Map<string, string>();
      for (const i of items) for (const [ref, sha1] of store) if (sha1 === i.sha1) out.set(i.captureId, ref);
      return out;
    },
    send: async (file, item) => {
      const ref = `ref-${sent.length}-${item.filename}`;
      store.set(ref, item.sha1);
      sent.push(item.captureId);
      inPlace.set(item.captureId, item.replaceSha1 !== undefined);
      gps.set(item.captureId, (await exif.read(file)).GPSLatitude ?? null);
      state.onSend?.();
      return ref;
    },
    addToAlbums: async () => {},
    retire: async (ref) => {
      retired.push(ref);
    },
  };
  return { adapter, sent, retired, gps, inPlace, state };
}

let exif: ExifTool;

describe.skipIf(!url)("publish engine", () => {
  let db: pg.Pool;
  let dataDir: string;
  let run: typeof import("./run.js");
  let destination: typeof import("./destination.js");
  let fake: ReturnType<typeof fakeAdapter>;
  let destId: string;
  const files = readdirSync(FIXTURES).filter((f) => f.endsWith(".jpg"));
  let nextFile = 0;
  const ids: Record<string, string> = {};

  async function addMoment(
    name: string,
    opts: { kind?: "jpeg" | "raw" | "video"; species?: string; lat?: number; version?: boolean } = {},
  ): Promise<string> {
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, species_id, fingerprint, domain, lat, lon)
         VALUES ($1, $2, $3, 'wildlife', $4, $4) RETURNING id`,
        [OWNER, opts.species ?? SPECIES[0], `publish-${name}`, opts.lat ?? null],
      )
    ).rows[0].id;
    const src = path.join(
      dataDir,
      "library",
      `${name}.${{ raw: "CR3", video: "mp4", jpeg: "jpg" }[opts.kind ?? "jpeg"]}`,
    );
    copyFileSync(path.join(FIXTURES, files[nextFile++ % files.length]), src);
    await db.query(
      `INSERT INTO originals (capture_id, user_id, kind, ref_type, ref, managed, content_hash, file_size)
       VALUES ($1, $2, $3, 'path', $4, false, $5, 1)`,
      [id, OWNER, opts.kind ?? "jpeg", src, `sha256-${name}`],
    );
    ids[name] = id;
    return id;
  }

  async function dest(): Promise<PublishDestination> {
    return (await destination.loadDestination(destId, OWNER))!;
  }

  async function publish(opts: { dryRun?: boolean } = {}) {
    const job = run.publishJob(destId);
    expect(run.requestPublish(await dest(), { ...opts, adapter: fake.adapter })).toBe(true);
    await job.settled();
    return job.status;
  }

  const ledger = async () =>
    (
      await db.query<{ capture_id: string; remote_ref: string; sent_sha1: string }>(
        `SELECT capture_id, remote_ref, sent_sha1 FROM publish_ledger WHERE destination_id = $1`,
        [destId],
      )
    ).rows;
  // A change nothing written into the file shows, as showing another version makes.
  const touch = (id: string) =>
    db.query(`UPDATE captures_all SET cull_label = gen_random_uuid()::text WHERE id = $1`, [id]);
  const sentSince = (from: number) => fake.sent.slice(from).sort();

  async function cleanup() {
    await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[OWNER, BIG]]);
    await db.query(`DELETE FROM sync_tombstones WHERE user_id = ANY($1::uuid[])`, [[OWNER, BIG]]);
    await db.query(`DELETE FROM species WHERE id = ANY($1::uuid[])`, [[...SPECIES, SENSITIVE]]);
    await db.query(`DELETE FROM install_settings WHERE key LIKE $1`, [`%${OWNER}%`]);
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-publish-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "1";
    process.env.LIFER_APP_BUILD = "beaver";
    mkdirSync(path.join(dataDir, "library"));
    db = new pg.Pool({ connectionString: url });
    exif = new ExifTool({ maxProcs: 1 });
    run = await import("./run.js");
    destination = await import("./destination.js");
    await cleanup();
    for (const u of [OWNER, BIG])
      await db.query(`INSERT INTO users (id, email, password_hash, modes) VALUES ($1, $2, 'x', '{wildlife,general}')`, [
        u,
        `publish-${u}@test`,
      ]);
    for (const [i, s] of [...SPECIES, SENSITIVE].entries())
      await db.query(
        `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
         VALUES ($1, $2, $3, $4, 'aves')`,
        [s, 930100 + i, `Testus publicus${i}`, `Publish Bird ${i}`],
      );
    const { setSensitiveSettings } = await import("../settings/metadataSettings.js");
    await setSensitiveSettings(OWNER, { enabled: true, added: [SENSITIVE], removed: [] });

    await addMoment("plain", { lat: 49.25 });
    await addMoment("tagged");
    await addMoment("rawOnly", { kind: "raw" });
    await addMoment("clip", { kind: "video" });
    const fromImmich = await addMoment("fromImmich");
    await db.query(
      `INSERT INTO immich_assets (user_id, immich_asset_id, capture_id, immich_updated_at, checksum, outcome)
       VALUES ($1, 'asset-1', $2, now(), 'c', 'imported')`,
      [OWNER, fromImmich],
    );
    await addMoment("sensitive", { species: SENSITIVE, lat: 49.25 });
    const group = await addMoment("group");
    const version = await addMoment("version");
    await db.query(
      `INSERT INTO capture_versions (capture_id, group_capture_id, user_id, evidence, state)
       VALUES ($1, $2, $3, 'manual', 'linked')`,
      [version, group, OWNER],
    );
    destId = (
      await db.query<{ id: string }>(
        `INSERT INTO publish_destinations (user_id, kind, name) VALUES ($1, 'folder', 'Archive A') RETURNING id`,
        [OWNER],
      )
    ).rows[0].id;
    fake = fakeAdapter();
  }, 60_000);

  afterAll(async () => {
    await cleanup();
    await db.end();
    await exif.end();
    rmSync(dataDir, { recursive: true, force: true });
  }, 600_000);

  it("a first run is a dry run: counts, sends nothing", async () => {
    const status = await publish();
    expect(status.error).toBeNull();
    expect(status.result!.counts).toMatchObject({ toSend: 4, noEdit: 1, sensitive: 1, sent: 0, alreadyThere: 0 });
    expect(fake.sent).toEqual([]);
    expect(await ledger()).toEqual([]);
  });

  it("sends each due moment once; a second run sends nothing", async () => {
    await db.query(`UPDATE publish_destinations SET confirmed_at = now() WHERE id = $1`, [destId]);
    const status = await publish();
    expect(status.error).toBeNull();
    expect(status.result).toMatchObject({ state: "sent", counts: { sent: 4, noEdit: 1 } });
    expect(sentSince(0)).toEqual([ids.plain, ids.tagged, ids.sensitive, ids.group].sort());
    expect((await ledger()).length).toBe(4);
    await publish();
    expect(fake.sent.length).toBe(4);
  });

  it("a sensitive species' copy has no GPS; another photo keeps its location", () => {
    expect(fake.gps.get(ids.plain)).toBeCloseTo(49.25);
    expect(fake.gps.get(ids.sensitive)).toBeNull();
  });

  it("renders one moment to the same bytes every time", async () => {
    const { momentMetadata, renderMoment } = await import("./render.js");
    const { DEFAULT_FILE_WRITE } = await import("../uploads/sidecarNames.js");
    const src = path.join(dataDir, "library", "tagged.jpg");
    const meta = await momentMetadata(OWNER, ids.tagged, DEFAULT_FILE_WRITE, null);
    const a = await renderMoment(src, meta, DEFAULT_FILE_WRITE);
    const b = await renderMoment(src, meta, DEFAULT_FILE_WRITE);
    try {
      expect(a.sha1).toBe(b.sha1);
      expect((await ledger()).find((r) => r.capture_id === ids.tagged)?.sent_sha1).toBe(a.sha1);
    } finally {
      await a.dispose();
      await b.dispose();
    }
  });

  it("a sensitive species' copy in a format that takes a sidecar has no location in the sidecar either", async () => {
    const { momentMetadata, renderMoment } = await import("./render.js");
    const { stripPlans } = await import("../albums/export.js");
    const { DEFAULT_FILE_WRITE } = await import("../uploads/sidecarNames.js");
    // A 1x1 GIF: Lifer keeps a GIF's metadata in a sidecar.
    const src = path.join(dataDir, "library", "sensitive.gif");
    writeFileSync(src, Buffer.from("R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=", "base64"));
    const strip = (
      await stripPlans(OWNER, [{ capture_id: ids.sensitive, species_id: SENSITIVE, region_id: null }])
    ).get(ids.sensitive)!;
    expect(strip).toBeDefined();
    const meta = await momentMetadata(OWNER, ids.sensitive, DEFAULT_FILE_WRITE, strip);
    expect(meta.data?.lat).toBeCloseTo(49.25);
    const r = await renderMoment(src, meta, DEFAULT_FILE_WRITE);
    try {
      const dir = path.dirname(r.file);
      const sidecars = readdirSync(dir).filter((f) => f.endsWith(".xmp"));
      expect(sidecars.length).toBeGreaterThan(0);
      for (const f of [r.file, ...sidecars.map((x) => path.join(dir, x))])
        expect((await exif.read(f)).GPSLatitude ?? null).toBeNull();
    } finally {
      await r.dispose();
    }
  });

  it("changing a species or a tag resends only that moment", async () => {
    const before = fake.sent.length;
    await db.query(`UPDATE captures_all SET species_id = $2 WHERE id = $1`, [ids.plain, SPECIES[1]]);
    await db.query(`UPDATE captures_all SET tags = '{Feeder}' WHERE id = $1`, [ids.tagged]);
    // Touched but unchanged: checked, not sent.
    await touch(ids.group);
    await publish();
    expect(sentSince(before)).toEqual([ids.plain, ids.tagged].sort());
    // Only the metadata changed: the old copy may be replaced in place.
    expect(fake.inPlace.get(ids.plain)).toBe(true);
  });

  it("showing another version sends the new file and retires the old one only with the switch on", async () => {
    let before = fake.sent.length;
    await db.query(`UPDATE capture_versions SET displayed = true WHERE capture_id = $1`, [ids.version]);
    await touch(ids.group);
    await publish();
    expect(sentSince(before)).toEqual([ids.group]);
    expect(fake.inPlace.get(ids.group)).toBe(false);
    expect(fake.retired).toEqual([]);

    const versionRef = (await ledger()).find((r) => r.capture_id === ids.group)!.remote_ref;
    await db.query(`UPDATE capture_versions SET displayed = false WHERE capture_id = $1`, [ids.version]);
    await db.query(`UPDATE publish_destinations SET retire_replaced = true WHERE id = $1`, [destId]);
    await touch(ids.group);
    before = fake.sent.length;
    const status = await publish();
    // The first file is still at the destination, so it's found, not sent again.
    expect(status.result!.counts.alreadyThere).toBe(1);
    expect(fake.sent.length).toBe(before);
    expect(fake.retired).toEqual([versionRef]);
  });

  it("an unreachable destination ends waiting and the next run catches up", async () => {
    await addMoment("later");
    fake.state.up = false;
    const status = await publish();
    expect(status.result).toMatchObject({ state: "waiting", reason: "The folder's drive is asleep" });
    const row = await db.query(`SELECT last_state, last_reason FROM publish_destinations WHERE id = $1`, [destId]);
    expect(row.rows[0]).toEqual({ last_state: "waiting", last_reason: "The folder's drive is asleep" });
    fake.state.up = true;
    const before = fake.sent.length;
    await publish();
    expect(sentSince(before)).toEqual([ids.later]);
  });

  it("cancelling mid-run leaves no ledger row without a send", async () => {
    const added = [await addMoment("c1"), await addMoment("c2"), await addMoment("c3")];
    const before = fake.sent.length;
    fake.state.onSend = () => run.publishJob(destId).cancel();
    const status = await publish();
    fake.state.onSend = null;
    expect(status.cancelled).toBe(true);
    const sent = fake.sent.slice(before);
    expect(sent.length).toBe(1);
    expect((await ledger()).filter((r) => added.includes(r.capture_id)).map((r) => r.capture_id)).toEqual(sent);
  });

  it("never sends a RAW-only moment, a video or a photo that came from Immich", () => {
    expect(fake.sent).not.toContain(ids.rawOnly);
    expect(fake.sent).not.toContain(ids.clip);
    expect(fake.sent).not.toContain(ids.fromImmich);
  });

  it("300,000 moments with 10 changed: the select finds only those, in under a second", async () => {
    const big = (
      await db.query<{ id: string }>(
        `INSERT INTO publish_destinations (user_id, kind, name, confirmed_at) VALUES ($1, 'folder', 'Big', now())
         RETURNING id`,
        [BIG],
      )
    ).rows[0].id;
    await db.query(
      `INSERT INTO captures_all (user_id, fingerprint, domain)
       SELECT $1, 'publish-big-' || g, 'general' FROM generate_series(1, 300000) g`,
      [BIG],
    );
    await db.query(
      `INSERT INTO originals (capture_id, user_id, kind, ref_type, ref, managed, content_hash, file_size)
       SELECT id, user_id, 'jpeg', 'path', '/Volumes/Archive A/' || id || '.jpg', false, 'h' || id, 1
         FROM captures_all WHERE user_id = $1`,
      [BIG],
    );
    await db.query(
      `INSERT INTO publish_ledger (destination_id, capture_id, original_id, source_sha256, sent_sha1, metadata_hash, remote_ref)
       SELECT $2, o.capture_id, o.id, o.content_hash, 's', 'm', o.ref FROM originals o WHERE o.user_id = $1`,
      [BIG, big],
    );
    // As autovacuum leaves a real library.
    for (const t of ["captures_all", "originals", "publish_ledger"]) await db.query(`VACUUM ANALYZE ${t}`);
    const changed = await db.query<{ id: string }>(
      `UPDATE captures_all SET quality_rating = 3
        WHERE id IN (SELECT id FROM captures_all WHERE user_id = $1 ORDER BY random() LIMIT 10) RETURNING id`,
      [BIG],
    );
    const { PAGE_SIZE, selectDue } = await import("./select.js");
    const d = (await destination.loadDestination(big, BIG))!;
    const started = performance.now();
    const found: string[] = [];
    let after: string | null = null;
    for (;;) {
      const page = await selectDue(d, ["wildlife", "general"], { after });
      found.push(...page.map((m) => m.captureId));
      if (page.length < PAGE_SIZE) break;
      after = page[page.length - 1].captureId;
    }
    const elapsed = performance.now() - started;
    expect(found.sort()).toEqual(changed.rows.map((r) => r.id).sort());
    expect(elapsed).toBeLessThan(1000);
  }, 600_000);
});
