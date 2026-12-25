// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The change feed the Lightroom plugin writes from: paging, per catalogue, only confirmed values,
// private places left out, tombstones, and what a posted page records.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const desktop = vi.hoisted(() => ({ on: true }));
vi.mock("@lifer/core/config.js", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return Object.defineProperty({ ...real }, "SINGLE_USER_MODE", { get: () => desktop.on });
});

const url = process.env.TEST_DATABASE_URL;
const USER = "abcdabcd-0000-4000-8000-0000000f3e01";
const PLUGIN = "com.example.lrm3-03-feed";
const SPECIES = "abcdabcd-0000-4000-8000-0000000f3e02";
const HOST = { host: "127.0.0.1:4310", "x-lifer-client": "1" };
const CATALOG = "/Volumes/Archive A/Family Trips.lrcat";
const OTHER = "/Volumes/Archive A/Other.lrcat";

type Value = { kind: string; value: string; name: string };
type Item = {
  captureId: string;
  path: string;
  keywords: Value[];
  drop: Value[];
  rating?: number;
  flag?: string;
  label?: string;
  place?: { country: string; state: string; name: string };
  gps?: { latitude: number; longitude: number } | "none";
  text?: { key: string; value: string; rule: string; own?: string }[];
};
type Page = {
  keepInStep: boolean;
  items: Item[];
  deleted: string[];
  cursor: string | null;
  more: boolean;
  paused?: boolean;
  removalsApproved?: boolean;
};

describe.skipIf(!url)("Lightroom change feed", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let key: string;
  let species: { id: string; scientific_name: string };
  const ids: Record<string, string> = {};

  const get = async (query: string) => {
    const res = await app.inject({
      method: "GET",
      url: `/api/lightroom/v1/changes?catalog=${encodeURIComponent(CATALOG)}${query}`,
      headers: { ...HOST, "x-api-key": key },
    });
    return { status: res.statusCode, body: res.json() as Page & { error?: string } };
  };
  const applied = (cursor: string, photos: object[]) =>
    app.inject({
      method: "POST",
      url: "/api/lightroom/v1/changes/applied",
      headers: { ...HOST, "x-api-key": key },
      payload: { catalog: CATALOG, cursor, photos },
    });
  // Everything since the start, page after page.
  const all = async () => {
    const items: Item[] = [];
    let since = "";
    for (;;) {
      const { body } = await get(`&limit=2${since}`);
      items.push(...body.items);
      if (!body.more) return { items, cursor: body.cursor! };
      since = `&since=${body.cursor}`;
    }
  };
  const echo = (i: Item) => ({
    captureId: i.captureId,
    keywords: i.keywords,
    drop: i.drop,
    ...(i.rating !== undefined && { rating: i.rating }),
    ...(i.flag !== undefined && { flag: i.flag }),
    ...(i.label !== undefined && { label: i.label }),
  });

  async function cleanup() {
    await db.query(`DELETE FROM api_keys WHERE plugin_id = $1`, [PLUGIN]);
    await db.query(`DELETE FROM lightroom_catalogs WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM saved_spots WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM trips WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM sync_tombstones WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM install_settings WHERE key LIKE '%:' || $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
  }

  async function photo(name: string, catalog: string, cols: Record<string, unknown>) {
    const keys = Object.keys(cols);
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, fingerprint, ${keys.join(", ")})
         VALUES ($1, $2, ${keys.map((_, i) => `$${i + 3}`).join(", ")}) RETURNING id`,
        [USER, `lrm3-03-${name}`, ...Object.values(cols)],
      )
    ).rows[0].id;
    await db.query(
      `INSERT INTO lightroom_photos (user_id, catalog_uuid, capture_id, image_uuid, path) VALUES ($1, $2, $3, $4, $5)`,
      [USER, catalog, id, `img-${name}`, `/Volumes/Archive A/2024 Pictures/${name}.CR3`],
    );
    ids[name] = id;
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-lrm3-03-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "1";
    process.env.LIFER_LAUNCH_TOKEN = "lrm3-03-feed-test-launch-token";
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'lrm3-03@test', 'x', '{wildlife,general}')`,
      [USER],
    );
    // Its own species with no common name, so the default title is the scientific name.
    species = (
      await db.query(
        `INSERT INTO species (id, gbif_key, scientific_name, taxon_class) VALUES ($1, 915939, 'Lrfeedia plana', 'aves')
         RETURNING id, scientific_name`,
        [SPECIES],
      )
    ).rows[0];
    for (const c of [CATALOG, OTHER])
      await db.query(
        `INSERT INTO lightroom_catalogs (user_id, catalog_uuid, path, keep_in_step) VALUES ($1, $2, $2, true)`,
        [USER, c],
      );
    const event = (
      await db.query<{ id: string }>(
        `INSERT INTO trips (user_id, name, source_folder, destination_folder, kind) VALUES ($1, 'Harbour Day', 'a', 'a', 'event') RETURNING id`,
        [USER],
      )
    ).rows[0].id;
    ids.trip = event;
    await db.query(
      `INSERT INTO saved_spots (user_id, name, lat, lon, geoprivacy) VALUES ($1, 'Secret Pond', 10, 10, 'private')`,
      [USER],
    );
    await photo("confirmed", CATALOG, {
      domain: "wildlife",
      species_id: species.id,
      identification_state: "confirmed",
      tags: ["heron"],
      quality_rating: 4,
      cull_verdict: "pick",
      cull_label: "red",
      location_label: "Marsh Trail",
    });
    await photo("suggested", CATALOG, {
      domain: "wildlife",
      species_id: species.id,
      identification_state: "suggested",
      location_label: "Secret Pond",
    });
    await photo("event", CATALOG, { domain: "general", trip_id: event, tags: ["Team|Lions"], cull_label: "orange" });
    await photo("other", OTHER, { domain: "general", tags: ["elsewhere"] });
    const { issuePluginKey } = await import("../../plugins/pairing.js");
    key = await issuePluginKey(USER, PLUGIN, "Feed App", ["userdata.read", "userdata.write"]);
    const { installSchemas } = await import("../../lib/schema.js");
    const { apiRoutes } = await import("../../apiRoutes.js");
    const { desktopRequestGate } = await import("../../auth/desktopGate.js");
    app = Fastify();
    installSchemas(app);
    await app.register(cookie);
    app.addHook("onRequest", desktopRequestGate(4310));
    await app.register(apiRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (db) {
      await cleanup();
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("pages through the catalogue's own photos with only confirmed values and no private place", async () => {
    const { items } = await all();
    const byId = new Map(items.map((i) => [i.captureId, i]));
    expect(items.map((i) => i.captureId).sort()).toEqual([ids.confirmed, ids.suggested, ids.event].sort());

    const confirmed = byId.get(ids.confirmed)!;
    expect(confirmed.path).toBe("/Volumes/Archive A/2024 Pictures/confirmed.CR3");
    expect(confirmed.keywords).toEqual([
      { kind: "species", value: species.id, name: species.scientific_name },
      { kind: "tag", value: "heron", name: "heron" },
      { kind: "place", value: "Marsh Trail", name: "Marsh Trail" },
    ]);
    expect([confirmed.rating, confirmed.flag, confirmed.label]).toEqual([4, "pick", "red"]);
    expect(confirmed.place).toEqual({ country: "", state: "", name: "Marsh Trail" });

    // A suggestion never comes, nor a private place; nothing was sent before, so nothing is cleared.
    const suggested = byId.get(ids.suggested)!;
    expect(suggested.keywords).toEqual([]);
    expect([suggested.rating, suggested.flag, suggested.label, suggested.place]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);

    // A label Lightroom lacks stays out.
    const event = byId.get(ids.event)!;
    expect(event.keywords).toEqual([
      { kind: "event", value: ids.trip, name: "Harbour Day" },
      { kind: "tag", value: "Team|Lions", name: "Team|Lions" },
    ]);
    expect(event.label).toBeUndefined();
  });

  it("leaves out a player only Lightroom's People faces gave, so it doesn't come back as a keyword", async () => {
    await db.query(`UPDATE captures_all SET tags = '{Team|Lions,Player|Sam Lee,Player|Jo Park}' WHERE id = $1`, [
      ids.event,
    ]);
    await db.query(
      `INSERT INTO capture_tag_sources (capture_id, user_id, tag, source, state) VALUES
         ($1, $2, 'Player|Sam Lee', 'lightroom', 'confirmed'), ($1, $2, 'Player|Jo Park', 'lightroom', 'confirmed'),
         ($1, $2, 'Player|Jo Park', 'user', 'confirmed')`,
      [ids.event, USER],
    );
    try {
      const event = (await all()).items.find((i) => i.captureId === ids.event)!;
      expect(event.keywords.filter((k) => k.kind === "tag").map((k) => k.value)).toEqual([
        "Team|Lions",
        "Player|Jo Park",
      ]);
    } finally {
      await db.query(`DELETE FROM capture_tag_sources WHERE capture_id = $1`, [ids.event]);
      await db.query(`UPDATE captures_all SET tags = '{Team|Lions}' WHERE id = $1`, [ids.event]);
    }
  });

  it("records a written page, then sends only what changed and what to take off", async () => {
    const { items, cursor } = await all();
    expect((await applied(cursor, items.map(echo))).statusCode).toBe(200);
    const ledger = await db.query(
      `SELECT count(*)::int AS n FROM lightroom_sync_ledger WHERE user_id = $1 AND source = 'lifer'`,
      [USER],
    );
    expect(ledger.rows[0].n).toBeGreaterThan(0);

    // Nothing changed since the saved cursor but the ties at it, which carry no marks now.
    const again = await get("");
    expect(again.body.items.every((i) => i.rating === undefined && i.flag === undefined && i.drop.length === 0)).toBe(
      true,
    );

    await db.query(
      `UPDATE captures_all SET tags = '{}', quality_rating = NULL, location_label = NULL, trip_id = NULL WHERE id = ANY($1)`,
      [[ids.confirmed, ids.event]],
    );
    const next = await get(`&since=${cursor}`);
    const byId = new Map(next.body.items.map((i) => [i.captureId, i]));
    const confirmed = byId.get(ids.confirmed)!;
    expect(confirmed.keywords).toEqual([{ kind: "species", value: species.id, name: species.scientific_name }]);
    expect(confirmed.drop).toEqual(
      expect.arrayContaining([
        { kind: "tag", value: "heron", name: "heron" },
        { kind: "place", value: "Marsh Trail", name: "Marsh Trail" },
      ]),
    );
    expect([confirmed.rating, confirmed.flag]).toEqual([0, undefined]);
    expect(confirmed.place).toEqual({ country: "", state: "", name: "" });
    expect(byId.get(ids.event)!.drop).toEqual(
      expect.arrayContaining([
        { kind: "event", value: "Harbour Day", name: "Harbour Day" },
        { kind: "tag", value: "Team|Lions", name: "Team|Lions" },
      ]),
    );

    // Once written, the removals are settled.
    expect((await applied(next.body.cursor!, next.body.items.map(echo))).statusCode).toBe(200);
    await db.query(`UPDATE captures_all SET cull_label = 'blue' WHERE id = $1`, [ids.confirmed]);
    const last = await get(`&since=${next.body.cursor}`);
    expect(last.body.items).toHaveLength(1);
    expect(last.body.items[0].drop).toEqual([]);
    expect(last.body.items[0].label).toBe("blue");

    // A renamed event comes again under its new name, and its old keyword goes.
    await db.query(`UPDATE captures_all SET trip_id = $2 WHERE id = $1`, [ids.event, ids.trip]);
    const back = await get(`&since=${last.body.cursor}`);
    expect((await applied(back.body.cursor!, back.body.items.map(echo))).statusCode).toBe(200);
    await db.query(`UPDATE trips SET name = 'Harbour Night' WHERE id = $1`, [ids.trip]);
    const renamed = (await get(`&since=${back.body.cursor}`)).body.items;
    expect(renamed.map((i) => i.captureId)).toEqual([ids.event]);
    expect(renamed[0].keywords).toContainEqual({ kind: "event", value: ids.trip, name: "Harbour Night" });
    expect(renamed[0].drop).toEqual([{ kind: "event", value: "Harbour Day", name: "Harbour Day" }]);
  });

  it("carries coordinates and templated fields as file writes did, never a hidden place's coordinates", async () => {
    const { setMetadataTemplate, setSensitiveSettings } = await import("../../settings/metadataSettings.js");
    const { cursor } = await all();
    await setMetadataTemplate(USER, {
      creator: "Pat Example",
      copyright: "",
      credit: "Example Press",
      usageTerms: "",
      caption: "",
      replaceExisting: true,
    });
    await setSensitiveSettings(USER, { enabled: true, added: [], removed: [] });
    await db.query(`UPDATE captures_all SET lat = 47.5, lon = -122.25, tags = '{gps}' WHERE id = $1`, [ids.confirmed]);
    // Inside the private spot.
    await db.query(`UPDATE captures_all SET lat = 10, lon = 10, tags = '{secret}' WHERE id = $1`, [ids.event]);
    const page = await get(`&since=${cursor}`);
    const byId = new Map(page.body.items.map((i) => [i.captureId, i]));
    const confirmed = byId.get(ids.confirmed)!;
    expect(confirmed.gps).toEqual({ latitude: 47.5, longitude: -122.25 });
    expect(confirmed.text).toEqual(
      expect.arrayContaining([
        { key: "title", value: species.scientific_name, rule: "replace" },
        { key: "creator", value: "Pat Example", rule: "overwrite" },
        { key: "provider", value: "Example Press", rule: "overwrite" },
      ]),
    );
    expect(byId.get(ids.event)!.gps).toBeUndefined();

    // Once written, neither comes again until it changes; a sensitive species' coordinates never come.
    const written = page.body.items.map((i) => ({
      ...echo(i),
      gps: i.gps,
      text: i.text?.map(({ key, value }) => ({ key, value })),
    }));
    expect((await applied(page.body.cursor!, written)).statusCode).toBe(200);
    await db.query(`UPDATE captures_all SET tags = '{gps2}' WHERE id = $1`, [ids.confirmed]);
    const same = (await get(`&since=${page.body.cursor}`)).body.items[0];
    expect([same.gps, same.text]).toEqual([undefined, undefined]);
    await setSensitiveSettings(USER, { enabled: true, added: [species.id], removed: [] });
    await db.query(`UPDATE captures_all SET lat = 1, lon = 1 WHERE id = $1`, [ids.confirmed]);
    expect((await get(`&since=${page.body.cursor}`)).body.items[0].gps).toBeUndefined();
    await setSensitiveSettings(USER, { enabled: true, added: [], removed: [] });
    expect((await get(`&since=${page.body.cursor}`)).body.items[0].gps).toEqual({ latitude: 1, longitude: 1 });
  });

  it("holds a page the person kept many keywords on until they choose in the app", async () => {
    const { settleFeedPause } = await import("./feed.js");
    const { syncSummary } = await import("./watch.js");
    await photo("held", CATALOG, { domain: "general", tags: ["Keep me", "Other"] });
    const start = await all();
    expect((await applied(start.cursor, start.items.map(echo))).statusCode).toBe(200);
    await db.query(`UPDATE captures_all SET tags = '{Other}' WHERE id = $1`, [ids.held]);
    const hold = () =>
      app.inject({
        method: "POST",
        url: "/api/lightroom/v1/changes/paused",
        headers: { ...HOST, "x-api-key": key },
        payload: { catalog: CATALOG, cursor: start.cursor, removals: 900 },
      });
    expect((await hold()).statusCode).toBe(200);
    const held = await get(`&since=${start.cursor}`);
    expect(held.body).toMatchObject({ keepInStep: true, paused: true, items: [], cursor: null, more: false });
    expect((await syncSummary(USER, CATALOG)).toLightroom).toMatchObject({ removals: 900 });

    // Keep them: the removal is settled, the photo's other changes still come, and nothing is held.
    expect(await settleFeedPause(USER, CATALOG, false)).toBe(true);
    const kept = (await get(`&since=${start.cursor}`)).body;
    expect(kept.paused).toBeUndefined();
    expect(kept.items.find((i) => i.captureId === ids.held)!.drop).toEqual([]);
    expect((await syncSummary(USER, CATALOG)).toLightroom).toBeNull();

    // Take them off: the next pages say so, until the last one is written.
    await db.query(`UPDATE captures_all SET tags = '{}' WHERE id = $1`, [ids.held]);
    expect((await hold()).statusCode).toBe(200);
    expect(await settleFeedPause(USER, CATALOG, true)).toBe(true);
    const approved = (await get(`&since=${start.cursor}`)).body;
    expect(approved.removalsApproved).toBe(true);
    expect(approved.items.find((i) => i.captureId === ids.held)!.drop).toEqual([
      { kind: "tag", value: "Other", name: "Other" },
    ]);
    const done = await app.inject({
      method: "POST",
      url: "/api/lightroom/v1/changes/applied",
      headers: { ...HOST, "x-api-key": key },
      payload: { catalog: CATALOG, cursor: approved.cursor, photos: approved.items.map(echo), more: false },
    });
    expect(done.statusCode).toBe(200);
    expect((await get(`&since=${approved.cursor}`)).body.removalsApproved).toBeUndefined();
  });

  it("lists photos deleted since the cursor", async () => {
    const { cursor } = await all();
    await db.query(`DELETE FROM captures_all WHERE id = $1`, [ids.suggested]);
    const res = await get(`&since=${cursor}`);
    expect(res.body.deleted).toContain(ids.suggested);
  });

  it("sends nothing while Keep in step is off, and refuses an unread catalogue and a bad cursor", async () => {
    await db.query(`UPDATE lightroom_catalogs SET keep_in_step = false WHERE user_id = $1 AND catalog_uuid = $2`, [
      USER,
      CATALOG,
    ]);
    try {
      const off = await get("");
      expect([off.status, off.body.keepInStep, off.body.items]).toEqual([200, false, []]);
    } finally {
      await db.query(`UPDATE lightroom_catalogs SET keep_in_step = true WHERE user_id = $1 AND catalog_uuid = $2`, [
        USER,
        CATALOG,
      ]);
    }
    const unread = await app.inject({
      method: "GET",
      url: `/api/lightroom/v1/changes?catalog=${encodeURIComponent("/nowhere.lrcat")}`,
      headers: { ...HOST, "x-api-key": key },
    });
    expect([unread.statusCode, unread.json().code]).toEqual([404, "not_read"]);
    expect((await get("&since=bogus")).status).toBe(400);
  });

  it("answers a server with one sentence", async () => {
    desktop.on = false;
    try {
      const res = await get("");
      expect([res.status, res.body.error]).toEqual([
        400,
        "Keeping in step with Lightroom is for the Lifer desktop app.",
      ]);
    } finally {
      desktop.on = true;
    }
  });
});
