// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The Gallery, search, similar photos, scenes, the map's Needs placing tray, the timeline and the
// folder tree read every mode that's on, and only those.
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EMBEDDING_MODEL_VERSION } from "@lifer/core/config.js";

const url = process.env.TEST_DATABASE_URL;
const USER = "ffffffff-0000-4000-8000-000000000e51";
const SPECIES = "ffffffff-0000-4000-8000-000000000ea1";
const DRIVE = "ffffffff-0000-4000-8000-000000000eb1";

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown }) => {
    request.user = { id: USER, email: "gallery-modes@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});
// CLIP text: "lighthouse" points one way, every other prompt (the noise ones) another.
vi.mock("@lifer/core/species/textEmbedding.js", () => ({
  embedTextVectors: async (texts: string[]) =>
    texts.map((t) => Float32Array.from(t.includes("lighthouse") ? [1, 0, 0, 0] : [0, 1, 0, 0])),
}));

describe.skipIf(!url)("Gallery with more than one mode", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  const ids: Record<string, string> = {};

  const get = async (path: string) => {
    const res = await app.inject({ method: "GET", url: `/api${path}` });
    return { status: res.statusCode, body: res.json() };
  };
  const listed = async (path: string) =>
    ((await get(path)).body.items as Array<{ captureId: string }>).map((i) => i.captureId);

  async function setModes(modes: string) {
    await db.query(`UPDATE users SET modes = $2 WHERE id = $1`, [USER, modes]);
    (await import("../lib/modes.js")).forgetModes();
    (await import("./routes.js")).clearGallerySearchCaches();
    (await import("./folders.js")).clearFolderTreeCache();
  }

  async function capture(
    name: string,
    mode: "wildlife" | "general",
    takenAt: string | null,
    file: { ref: string; volumeRel?: string },
    vector: number[] | null,
    label: string | null = null,
  ) {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, species_id, domain, fingerprint, taken_at, location_label)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [USER, mode === "wildlife" ? SPECIES : null, mode, `gallery-modes-${name}`, takenAt, label],
    );
    const id = c.rows[0].id;
    const p = await db.query<{ id: string }>(
      `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, '/nowhere/d.webp', '/nowhere/t.webp') RETURNING id`,
      [id],
    );
    await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [p.rows[0].id, id]);
    await db.query(
      `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, user_id, content_hash, file_size, volume_id, volume_relative_path)
       VALUES ($1, 'jpeg', 'path', $2, false, $3, $4, 1, $5, $6)`,
      [id, file.ref, USER, `hash-${name}`, file.volumeRel ? DRIVE : null, file.volumeRel ?? null],
    );
    if (vector)
      await db.query(`INSERT INTO capture_embeddings (capture_id, embedding, model_version) VALUES ($1, $2, $3)`, [
        id,
        vector,
        EMBEDDING_MODEL_VERSION,
      ]);
    ids[name] = id;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = new pg.Pool({ connectionString: url });
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'gallery-modes@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 915101, 'Modus mixtus', 'Mixed Plover', 'aves') ON CONFLICT (id) DO NOTHING`,
      [SPECIES],
    );
    await db.query(
      `INSERT INTO storage_volumes (id, user_id, kind, label, platform_volume_id, last_known_mount_path)
       VALUES ($1, $2, 'drive', 'Travel Drive', 'gallery-modes-unplugged', '/Volumes/Travel Drive')`,
      [DRIVE, USER],
    );
    // A wildlife photo and two General near-duplicates in one folder; a wildlife frame between
    // them looks the same as the General ones but is another subject.
    await capture(
      "w1",
      "wildlife",
      "2019-05-01T10:00:00Z",
      { ref: "/lib/Shared/w1.jpg" },
      [0, 1, 0, 0],
      "Harbour Point",
    );
    await capture(
      "g1",
      "general",
      "2019-05-01T10:00:01Z",
      { ref: "/lib/Shared/g1.jpg" },
      [1, 0, 0, 0],
      "Harbour Point",
    );
    await capture("w2", "wildlife", "2019-05-01T10:00:01.500Z", { ref: "/lib/Shared/w2.jpg" }, [1, 0, 0, 0]);
    await capture("g2", "general", "2019-05-01T10:00:02Z", { ref: "/lib/Shared/sub/g2.jpg" }, [1, 0, 0, 0]);
    // Either side of a new year, one on a drive that isn't plugged in.
    await capture("dec", "general", "2013-12-31T23:00:00Z", { ref: "/lib/Other/dec.jpg" }, null);
    await capture(
      "jan",
      "general",
      "2014-01-02T09:00:00Z",
      { ref: "/Volumes/Travel Drive/Lifer Originals/Trip/jan.jpg", volumeRel: "/Lifer Originals/Trip/jan.jpg" },
      null,
    );
    const { galleryRoutes } = await import("./routes.js");
    const { sceneRoutes } = await import("./sceneRoutes.js");
    const { galleryMapRoutes } = await import("./map.js");
    app = Fastify();
    await app.register(galleryRoutes, { prefix: "/api" });
    await app.register(sceneRoutes, { prefix: "/api" });
    await app.register(galleryMapRoutes, { prefix: "/api" });
    await app.ready();
  });

  beforeEach(() => setModes("{wildlife,general}"));

  afterAll(async () => {
    await app?.close();
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    await db.end();
  });

  it("lists and counts General photos with Wildlife ones, and not with Wildlife alone", async () => {
    const all = await get("/gallery");
    expect(all.body.total).toBe(6);
    const g1 = all.body.items.find((i: { captureId: string }) => i.captureId === ids.g1);
    expect(g1).toMatchObject({ speciesId: null, scientificName: null, taxonClass: null });
    // Species sorts page General photos after the species ones.
    const byName = await listed("/gallery?sort=name&limit=2");
    expect(byName.slice(0, 2).sort()).toEqual([ids.w1, ids.w2].sort());
    const pages: string[] = [];
    for (let cursor: string | null = null, n = 0; n < 10; n++) {
      const page: { body: { items: Array<{ captureId: string }>; nextCursor: string | null } } = await get(
        `/gallery?sort=taxonomic&limit=2${cursor ? `&cursor=${cursor}` : ""}`,
      );
      pages.push(...page.body.items.map((i) => i.captureId));
      cursor = page.body.nextCursor;
      if (!cursor) break;
    }
    expect(pages.sort()).toEqual(Object.values(ids).sort());

    await setModes("{wildlife}");
    const wild = await get("/gallery");
    expect(wild.body.total).toBe(2);
    expect(wild.body.items.map((i: { captureId: string }) => i.captureId).sort()).toEqual([ids.w1, ids.w2].sort());
  });

  it("says whether the view holds any photo", async () => {
    expect((await get("/gallery/has-video")).body.hasPhotos).toBe(true);
    await setModes("{vehicles}");
    expect((await get("/gallery/has-video")).body.hasPhotos).toBe(false);
    await setModes("{general}");
    expect((await get("/gallery/has-video")).body.hasPhotos).toBe(true);
  });

  it("reads exactly the captures view for Wildlife alone", async () => {
    const { galleryCapturesSource } = await import("./routes.js");
    expect(galleryCapturesSource({ onlyHidden: false, modes: ["wildlife"] })).toBe("captures");
    expect(galleryCapturesSource({ onlyHidden: false })).toBe("captures");
  });

  it("finds General photos by place, date and picture", async () => {
    const found = async (q: string) => (await listed(`/gallery/search?q=${encodeURIComponent(q)}`)).sort();
    expect(await found("harbour point")).toEqual([ids.w1, ids.g1].sort());
    expect(await found("2013")).toEqual([ids.dec]);
    expect(await found("lighthouse")).toEqual(expect.arrayContaining([ids.g1, ids.g2]));
    await setModes("{wildlife}");
    expect(await found("harbour point")).toEqual([ids.w1]);
    expect(await found("2013")).toEqual([]);
  });

  it("offers General photos in the Needs placing tray", async () => {
    const tray = await get("/gallery/map/unplaced");
    const keys = tray.body.groups.map((g: { key: string }) => g.key);
    const photos = (
      await Promise.all(keys.map((k: string) => get(`/gallery/map/unplaced/photos?key=${encodeURIComponent(k)}`)))
    ).flatMap((r) => r.body.captureIds);
    expect(photos).toEqual(expect.arrayContaining([ids.g1, ids.dec, ids.jan]));
    await setModes("{wildlife}");
    const wildTray = await get("/gallery/map/unplaced");
    expect(wildTray.body.groups.reduce((n: number, g: { count: number }) => n + g.count, 0)).toBe(2);
  });

  it("groups near-duplicates only within General", async () => {
    const similar = await get("/gallery/similar");
    expect(similar.body.groups).toHaveLength(1);
    expect(similar.body.groups[0]).toMatchObject({ captureId: ids.g1, count: 2, speciesId: null });
    expect((await listed(`/gallery?similarTo=${ids.g2}`)).sort()).toEqual([ids.g1, ids.g2].sort());
    await setModes("{wildlife}");
    expect((await get("/gallery/similar")).body.groups).toEqual([]);
  });

  it("builds bursts and scenes from the modes on", async () => {
    const scene = await get(`/captures/${ids.g1}/scene`);
    expect(scene.status).toBe(200);
    expect(scene.body.burst).toContain(ids.g1);
    await setModes("{wildlife}");
    expect((await get(`/captures/${ids.g1}/scene`)).status).toBe(404);
  });

  it("counts photos per month and jumps to a month across a year boundary", async () => {
    const months = (await get("/gallery/months")).body.months;
    expect(months).toEqual([
      { month: "2019-05", count: 4 },
      { month: "2014-01", count: 1 },
      { month: "2013-12", count: 1 },
    ]);
    expect((await listed("/gallery?startAt=2013-12"))[0]).toBe(ids.dec);
    expect((await listed("/gallery?startAt=2014-01"))[0]).toBe(ids.jan);
    // The first page's total still counts everything the filters match.
    expect((await get("/gallery?startAt=2013-12")).body.total).toBe(6);
    expect((await get("/gallery?startAt=2013-12&sort=oldest")).status).toBe(400);
    expect((await get("/gallery?startAt=2013-13")).status).toBe(400);
  });

  it("puts a photo in the month of the camera's clock, in the months and the jump alike", async () => {
    // 31 March 20:00 at UTC-5 is 1 April in UTC.
    await capture("late", "general", "2026-04-01T01:00:00Z", { ref: "/lib/Other/late.jpg" }, null);
    await db.query(`UPDATE captures_all SET taken_at_offset_minutes = -300 WHERE id = $1`, [ids.late]);
    try {
      expect((await get("/gallery/months")).body.months[0]).toEqual({ month: "2026-03", count: 1 });
      expect((await listed("/gallery?startAt=2026-03"))[0]).toBe(ids.late);
    } finally {
      await db.query(`DELETE FROM captures_all WHERE id = $1`, [ids.late]);
    }
  });

  it("lists real folders with counts per mode, a drive's while it's unplugged", async () => {
    type Folder = {
      key: string;
      parent: string | null;
      name: string;
      counts: Record<string, number>;
      connected: boolean;
    };
    const folders = (await get("/gallery/folders")).body.folders as Folder[];
    const at = (key: string) => folders.find((f) => f.key === key);
    expect(at("/lib/Shared")).toMatchObject({ counts: { wildlife: 2, general: 2 }, connected: true });
    expect(at("/lib/Shared/sub")).toMatchObject({ parent: "/lib/Shared", name: "sub", counts: { general: 1 } });
    expect(at("/lib")).toMatchObject({ parent: null, counts: { wildlife: 2, general: 3 } });
    expect(at(`${DRIVE}:`)).toMatchObject({ parent: null, name: "Travel Drive", connected: false });
    expect(at(`${DRIVE}:/Lifer Originals/Trip`)).toMatchObject({
      parent: `${DRIVE}:`,
      name: "Lifer Originals/Trip",
      counts: { general: 1 },
      connected: false,
    });
    // A folder filter lists what's in it or below, on a drive too.
    expect((await listed(`/gallery?folder=${encodeURIComponent("/lib/Shared")}`)).sort()).toEqual(
      [ids.w1, ids.g1, ids.w2, ids.g2].sort(),
    );
    expect(await listed(`/gallery?folder=${encodeURIComponent(`${DRIVE}:`)}`)).toEqual([ids.jan]);
    expect(await listed(`/gallery?folder=${encodeURIComponent("/lib/Sha")}`)).toEqual([]);

    // A photo the grid doesn't list (no current photo) isn't counted.
    await capture("bare", "general", null, { ref: "/lib/Bare/bare.jpg" }, null);
    await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE id = $1`, [ids.bare]);
    await setModes("{wildlife,general}");
    try {
      const after = (await get("/gallery/folders")).body.folders as Folder[];
      expect(after.find((f) => f.key === "/lib/Bare")).toBeUndefined();
      expect(after.find((f) => f.key === "/lib")?.counts).toEqual({ wildlife: 2, general: 3 });
    } finally {
      await db.query(`DELETE FROM captures_all WHERE id = $1`, [ids.bare]);
    }

    await setModes("{wildlife}");
    const wild = (await get("/gallery/folders")).body.folders as Folder[];
    expect(wild.map((f) => f.key)).toEqual(["/lib/Shared"]);
    expect(wild[0].counts).toEqual({ wildlife: 2 });
  });
});
