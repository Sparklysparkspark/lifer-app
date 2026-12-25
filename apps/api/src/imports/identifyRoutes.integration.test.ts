// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The identify routes with a fake ranking: a file on disk or an uploaded copy is ranked without
// being imported, the refusals say why, and /confirm settles only photos Lifer already has.
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Set before anything loads core's config, which reads them once (and the repo .env otherwise).
const scratchDir = vi.hoisted(() => {
  const fs = process.getBuiltinModule("node:fs");
  const os = process.getBuiltinModule("node:os");
  const dir = fs.mkdtempSync(`${os.tmpdir()}/lifer-identify-file-`);
  process.env.DATA_DIR = dir;
  process.env.APP_DATA_DIR = `${dir}/app-data`;
  process.env.SINGLE_USER_MODE = "0";
  return dir;
});
const SP = vi.hoisted(() => ["ffffffff-0000-4000-8000-000000000e01", "ffffffff-0000-4000-8000-000000000e02"]);
const fake = vi.hoisted(() => ({ ready: true, calls: [] as Array<{ regionId: string | null; takenAt: Date | null }> }));
vi.mock("@lifer/core/species/embeddings.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lifer/core/species/embeddings.js")>()),
  suggestionVectorKind: async () => (fake.ready ? { kind: "id-crop", space: {} } : null),
  suggestSpecies: async (
    _pool: unknown,
    _user: string,
    _bytes: Buffer,
    regionId: string | null,
    _n: number,
    takenAt: Date | null,
  ) => {
    fake.calls.push({ regionId, takenAt });
    return [
      {
        id: SP[0],
        scientific_name: "Testus identifyus",
        common_name: "Test Eagle",
        score: 0.9,
        source: "reference_photo",
        confident: true,
        matchPercent: 92,
      },
      {
        id: SP[1],
        scientific_name: "Testus otherus",
        common_name: "Other Eagle",
        score: 0.1,
        source: "reference_photo",
        confident: false,
        matchPercent: 8,
      },
    ];
  },
}));
vi.mock("@lifer/core/species/textEmbedding.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lifer/core/species/textEmbedding.js")>()),
  isTextModelDownloaded: () => false,
}));

const url = process.env.TEST_DATABASE_URL;
const USER = "ffffffff-0000-4000-8000-000000000e10";
const KEY = "lifer_test_identify_file_token_e10";
const OLD_KEY = "lifer_test_identify_file_token_e11";

describe.skipIf(!url)("identify routes", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  const photoPath = path.join(scratchDir, "lightroom", "IMG_0001.jpg");

  const post = (route: string, body: object, key = KEY) =>
    app.inject({ method: "POST", url: `/api/imports/v1/${route}`, headers: { "x-api-key": key }, payload: body });

  async function cleanup() {
    await db.query(`DELETE FROM api_keys WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = ANY($1)`, [SP]);
  }

  async function capture(ref: string, speciesId: string, state: string, takenAt = "2026-05-01T12:00:00Z") {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, species_id, fingerprint, taken_at, identification_state)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [USER, speciesId, `identify-${ref}`, takenAt, state],
    );
    await db.query(
      `INSERT INTO originals (user_id, capture_id, kind, ref_type, ref, managed, content_hash, file_size)
       VALUES ($1, $2, 'jpeg', 'path', $3, false, $4, 1)`,
      [USER, c.rows[0].id, ref, `identify-${ref}`],
    );
    return c.rows[0].id;
  }
  const speciesOf = async (id: string) =>
    (
      await db.query<{ species_id: string; identification_state: string }>(
        `SELECT species_id, identification_state FROM captures_all WHERE id = $1`,
        [id],
      )
    ).rows[0];

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 930101, 'Testus identifyus', 'Test Eagle', 'aves'), ($2, 930102, 'Testus otherus', 'Other Eagle', 'aves')`,
      SP,
    );
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'identify-file@test', 'x', '{wildlife}')`,
      [USER],
    );
    await db.query(`INSERT INTO user_species (user_id, species_id, state) VALUES ($1, $2, 'collected')`, [USER, SP[1]]);
    const { hashApiKey } = await import("../auth/apiKeys.js");
    await db.query(
      `INSERT INTO api_keys (user_id, name, key_hash, permissions) VALUES ($1, 'new', $2, $3), ($1, 'old', $4, $5)`,
      [USER, hashApiKey(KEY), ["identify"], hashApiKey(OLD_KEY), ["imports.write"]],
    );
    const { mkdirSync } = await import("node:fs");
    mkdirSync(path.dirname(photoPath), { recursive: true });
    writeFileSync(
      photoPath,
      await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 90, g: 80, b: 30 } } })
        .jpeg()
        .toBuffer(),
    );
    writeFileSync(path.join(scratchDir, "lightroom", "notes.txt"), "not a photo");
    const { installSchemas } = await import("../lib/schema.js");
    const { folderImportRoutes } = await import("./folderRoutes.js");
    app = Fastify();
    installSchemas(app);
    await app.register(cookie);
    await app.register(multipart);
    await app.register(folderImportRoutes, { prefix: "/api" });
    await app.ready();
  });

  beforeEach(() => {
    fake.ready = true;
    fake.calls = [];
  });

  afterAll(async () => {
    await app?.close();
    if (db) {
      await cleanup();
      await db.end();
    }
    const { closeExiftool } = await import("../uploads/exif.js");
    await closeExiftool();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(scratchDir, { recursive: true, force: true });
  });

  it("ranks a file on disk with the life list verdict, using the sent time when the file has none", async () => {
    const res = await post("identify", { path: photoPath, takenAt: "2026-05-01T07:30:00" });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(
      body.suggestions.map((s: { common_name: string; newForLifeList: boolean }) => [s.common_name, s.newForLifeList]),
    ).toEqual([
      ["Test Eagle", true],
      ["Other Eagle", false],
    ]);
    expect(body.suggestions[0]).toMatchObject({ confident: true, matchPercent: 92 });
    expect(body.takenAt).toBe("2026-05-01T07:30:00");
    expect(fake.calls[0].takenAt?.toISOString()).toBe("2026-05-01T07:30:00.000Z");
    const rows = await db.query(`SELECT 1 FROM captures_all WHERE user_id = $1`, [USER]);
    expect(rows.rowCount).toBe(0);
  });

  it("accepts a key paired before the identify scope existed", async () => {
    expect((await post("identify", { path: photoPath }, OLD_KEY)).statusCode).toBe(200);
  });

  it("says why it can't identify", async () => {
    expect((await post("identify", { path: "relative/IMG.jpg" })).statusCode).toBe(400);
    // A server never says whether a path exists, so a missing file reads as not allowed.
    const missing = await post("identify", { path: path.join(scratchDir, "lightroom", "gone.jpg") });
    expect([missing.statusCode, missing.json().code]).toEqual([403, "path_not_allowed"]);
    const folder = await post("identify", { path: path.join(scratchDir, "lightroom") });
    expect([folder.statusCode, folder.json().code]).toEqual([404, "file_not_found"]);
    const outside = await post("identify", { path: "/definitely/not/allowed/IMG.jpg" });
    expect([outside.statusCode, outside.json().code]).toEqual([403, "path_not_allowed"]);
    const text = await post("identify", { path: path.join(scratchDir, "lightroom", "notes.txt") });
    expect([text.statusCode, text.json().code]).toEqual([415, "unreadable"]);
    fake.ready = false;
    const notReady = await post("identify", { path: photoPath });
    expect([notReady.statusCode, notReady.json().code]).toEqual([409, "models_not_ready"]);
  });

  it("asks for Wildlife when the account has it off, before anything else", async () => {
    const { forgetModes } = await import("../lib/modes.js");
    await db.query(`UPDATE users SET modes = '{general}' WHERE id = $1`, [USER]);
    forgetModes();
    try {
      fake.ready = false;
      const onDisk = await post("identify", { path: photoPath });
      expect([onDisk.statusCode, onDisk.json()]).toEqual([
        409,
        { code: "mode_off", error: expect.stringMatching(/^Turn on Wildlife in \w+ to identify species\.$/) },
      ]);
      const form = new FormData();
      form.append(
        "file",
        new Blob([new Uint8Array(await sharp(photoPath).toBuffer())], { type: "image/jpeg" }),
        "x.jpg",
      );
      const req = new Response(form);
      const uploaded = await app.inject({
        method: "POST",
        url: "/api/imports/v1/identify/upload",
        headers: { "x-api-key": KEY, "content-type": req.headers.get("content-type")! },
        payload: Buffer.from(await req.arrayBuffer()),
      });
      expect([uploaded.statusCode, uploaded.json().code]).toEqual([409, "mode_off"]);
      expect(fake.calls).toEqual([]);
    } finally {
      await db.query(`UPDATE users SET modes = '{wildlife}' WHERE id = $1`, [USER]);
      forgetModes();
    }
  });

  it("names the players in a Sports photo it holds, names only, and leaves them out with Sports off", async () => {
    const { forgetModes } = await import("../lib/modes.js");
    const ref = path.join(scratchDir, "games", "IMG_0001.jpg");
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, fingerprint, taken_at, domain, identification_state, tags)
       VALUES ($1, 'identify-sports', '2026-05-01T07:30:00Z', 'sports', 'confirmed', $2) RETURNING id`,
      [USER, ["Player|Sam Lee", "Team|Lions", "Player|Ana Ruiz"]],
    );
    await db.query(
      `INSERT INTO originals (user_id, capture_id, kind, ref_type, ref, managed, content_hash, file_size)
       VALUES ($1, $2, 'jpeg', 'path', $3, false, 'identify-sports', 1)`,
      [USER, c.rows[0].id, ref],
    );
    try {
      expect((await post("identify", { path: photoPath })).json()).not.toHaveProperty("players");

      await db.query(`UPDATE users SET modes = '{sports}' WHERE id = $1`, [USER]);
      forgetModes();
      fake.ready = false;
      fake.calls = [];
      // Lightroom's file at another place is the same photo by name and time.
      const sportsOnly = await post("identify", { path: photoPath, takenAt: "2026-05-01T07:30:00" });
      expect([sportsOnly.statusCode, sportsOnly.json()]).toEqual([
        200,
        {
          suggestions: [],
          notWildlife: null,
          inLifer: null,
          regionId: null,
          takenAt: null,
          players: [{ name: "Sam Lee" }, { name: "Ana Ruiz" }],
        },
      ]);
      expect(fake.calls).toEqual([]);

      await db.query(`UPDATE users SET modes = '{wildlife,sports}' WHERE id = $1`, [USER]);
      forgetModes();
      fake.ready = true;
      const both = (await post("identify", { path: photoPath, takenAt: "2026-05-01T07:30:00" })).json();
      expect(both.suggestions).toHaveLength(2);
      expect(both.players).toEqual([{ name: "Sam Lee" }, { name: "Ana Ruiz" }]);
      // Another file name: no photo of the app's, no players.
      const other = path.join(scratchDir, "lightroom", "IMG_0002.jpg");
      writeFileSync(other, await sharp(photoPath).toBuffer());
      expect((await post("identify", { path: other })).json().players).toEqual([]);
    } finally {
      await db.query(`UPDATE users SET modes = '{wildlife}' WHERE id = $1`, [USER]);
      forgetModes();
      await db.query(`DELETE FROM captures_all WHERE id = $1`, [c.rows[0].id]);
    }
  });

  it("ranks an uploaded copy and keeps nothing", async () => {
    const { uploadTmpDir } = await import("../uploads/common.js");
    const tmp = uploadTmpDir();
    const { mkdirSync } = await import("node:fs");
    mkdirSync(tmp, { recursive: true });
    const before = readdirSync(tmp).length;
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(await sharp(photoPath).toBuffer())], { type: "image/jpeg" }), "x.jpg");
    form.append("lat", "95");
    form.append("takenAt", "2026-06-02T08:00:00");
    const req = new Response(form);
    const res = await app.inject({
      method: "POST",
      url: "/api/imports/v1/identify/upload",
      headers: { "x-api-key": KEY, "content-type": req.headers.get("content-type")! },
      payload: Buffer.from(await req.arrayBuffer()),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().takenAt).toBe("2026-06-02T08:00:00");
    // An out-of-range latitude is ignored rather than ranked with.
    expect(fake.calls[0].regionId).toBeNull();
    expect(readdirSync(tmp).length).toBe(before);
  });

  it("settles the species of photos Lifer has, never overriding the user's own choice", async () => {
    const suggestedSame = await capture("/lr/a/IMG_1.jpg", SP[0], "suggested");
    const suggestedOther = await capture("/lr/a/IMG_2.jpg", SP[1], "suggested");
    const confirmedOther = await capture("/lr/a/IMG_3.jpg", SP[1], "confirmed");
    const movedFile = await capture("/old/place/IMG_4.JPG", SP[1], "suggested", "2026-05-01T18:00:00Z");
    const res = await post("identify/confirm", {
      photos: [
        { path: "/lr/a/IMG_1.jpg", speciesId: SP[0] },
        { path: "/LR/A/IMG_2.jpg", speciesId: SP[0] },
        { path: "/lr/a/IMG_3.jpg", speciesId: SP[0] },
        { path: "/new/place/img_4.jpg", takenAt: "2026-05-01T09:00:00", speciesId: SP[0] },
        { path: "/lr/a/IMG_9.jpg", takenAt: "2026-05-01T09:00:00", speciesId: SP[0] },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().results.map((r: { status: string }) => r.status)).toEqual([
      "confirmed",
      "changed",
      "differs",
      "changed",
      "not_in_lifer",
    ]);
    expect(res.json().results[2].liferSpecies).toBe("Other Eagle");
    expect(await speciesOf(suggestedSame)).toEqual({ species_id: SP[0], identification_state: "confirmed" });
    expect(await speciesOf(suggestedOther)).toEqual({ species_id: SP[0], identification_state: "confirmed" });
    expect(await speciesOf(confirmedOther)).toEqual({ species_id: SP[1], identification_state: "confirmed" });
    expect(await speciesOf(movedFile)).toEqual({ species_id: SP[0], identification_state: "confirmed" });
  });

  it("needs the identify scope to confirm", async () => {
    const res = await post("identify/confirm", { photos: [{ path: "/x/a.jpg", speciesId: SP[0] }] }, OLD_KEY);
    expect([res.statusCode, res.json().code]).toEqual([403, "missing_scope"]);
  });

  it("uses Lifer's species and place for a photo it has, when the file carries no place", async () => {
    const region = (
      await db.query<{ id: string }>(`INSERT INTO regions (name) VALUES ('Identify Testland') RETURNING id`)
    ).rows[0].id;
    const id = await capture(photoPath, SP[1], "confirmed");
    await db.query(`UPDATE captures_all SET region_id = $2 WHERE id = $1`, [id, region]);
    try {
      const res = await post("identify", { path: photoPath });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().inLifer).toEqual({
        speciesId: SP[1],
        scientificName: "Testus otherus",
        commonName: "Other Eagle",
        confirmed: true,
      });
      expect([res.json().regionId, fake.calls[0].regionId]).toEqual([region, region]);

      // A photo Lifer doesn't have has nothing to add.
      await db.query(`DELETE FROM captures_all WHERE id = $1`, [id]);
      const unknown = await post("identify", { path: photoPath });
      expect([unknown.json().inLifer, fake.calls[1].regionId]).toEqual([null, null]);
    } finally {
      await db.query(`DELETE FROM captures_all WHERE id = $1`, [id]);
      await db.query(`DELETE FROM regions WHERE id = $1`, [region]);
    }
  });

  it("puts the one species a keyword or folder names first, and nothing when they disagree", async () => {
    const { copyFileSync, mkdirSync } = await import("node:fs");
    const inFolder = path.join(scratchDir, "lightroom", "Test Eagle", "IMG_0002.jpg");
    mkdirSync(path.dirname(inFolder), { recursive: true });
    copyFileSync(photoPath, inFolder);
    const lead = async (body: object) => (await post("identify", body)).json().suggestions[0];

    expect(await lead({ path: photoPath, keywords: ["other eagle"] })).toMatchObject({
      id: SP[1],
      source: "keyword_tag",
      confident: true,
    });
    expect(await lead({ path: inFolder })).toMatchObject({ id: SP[0], source: "keyword_tag" });
    expect(await lead({ path: inFolder, keywords: ["Other Eagle"] })).toMatchObject({
      id: SP[0],
      source: "reference_photo",
    });

    // A RAW folder inside the species folder is named for the species above it.
    const inRawFolder = path.join(scratchDir, "lightroom", "Test Eagle", "RAW", "IMG_0003.jpg");
    mkdirSync(path.dirname(inRawFolder), { recursive: true });
    copyFileSync(photoPath, inRawFolder);
    expect(await lead({ path: inRawFolder })).toMatchObject({ id: SP[0], source: "keyword_tag" });

    // An uploaded copy carries Lightroom's own path, a Windows one here.
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(await sharp(photoPath).toBuffer())], { type: "image/jpeg" }), "x.jpg");
    form.append("path", "D:\\Photos\\Test Eagle\\RAW\\IMG_0004.jpg");
    const req = new Response(form);
    const uploaded = await app.inject({
      method: "POST",
      url: "/api/imports/v1/identify/upload",
      headers: { "x-api-key": KEY, "content-type": req.headers.get("content-type")! },
      payload: Buffer.from(await req.arrayBuffer()),
    });
    expect(uploaded.json().suggestions[0]).toMatchObject({ id: SP[0], source: "keyword_tag" });
  });

  it("ranks for Lightroom's place names, else the place chosen for the run", async () => {
    const [country, province] = ["66666666-6666-4666-8666-6666666669a1", "66666666-6666-4666-8666-6666666669a2"];
    await db.query(
      `INSERT INTO regions (id, name, parent_id, ebird_region_code, external_codes)
       VALUES ($1, 'Zedland', NULL, 'ZZ', '{ZZL}'), ($2, 'Zed North', $1, 'ZZ-N', '{}')`,
      [country, province],
    );
    await db.query(`INSERT INTO downloaded_packs (pack_id, region, taxon) VALUES ('zz-birds', 'Zedland', 'birds')`);
    try {
      const rankedFor = async (hints: object) => {
        fake.calls = [];
        expect((await post("identify", { path: photoPath, ...hints })).statusCode).toBe(200);
        return fake.calls[0].regionId;
      };
      expect(await rankedFor({ isoCountryCode: "zz", state: "zed north" })).toBe(province);
      expect(await rankedFor({ isoCountryCode: "ZZL" })).toBe(country);
      expect(await rankedFor({ country: "Zedland", state: "Nowhere" })).toBe(country);
      expect(await rankedFor({ regionId: country })).toBe(country);
      expect(await rankedFor({ isoCountryCode: "ZZ", regionId: "66666666-6666-4666-8666-666666666602" })).toBe(country);

      const places = await app.inject({
        method: "GET",
        url: "/api/imports/v1/identify/places",
        headers: { "x-api-key": KEY },
      });
      expect(places.json().places).toContainEqual({ id: country, name: "Zedland" });
    } finally {
      await db.query(`DELETE FROM downloaded_packs WHERE pack_id = 'zz-birds'`);
      await db.query(`DELETE FROM regions WHERE id = ANY($1)`, [[province, country]]);
    }
  });
});
