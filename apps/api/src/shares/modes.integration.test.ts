// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Suggested places, saved spot counts and tag lists follow the view; a public share follows the
// owner's modes, never a switcher, so a mode the owner turns off is hidden there too.
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const OWNER = "eeeeeeee-0000-4000-8000-000000000801";
const TOKEN = "lifer_test_share_modes_owner_801";
const SPECIES = "eeeeeeee-0000-4000-8000-000000000802";
const ALBUM = "eeeeeeee-0000-4000-8000-000000000803";

describe.skipIf(!url)("Shown places and tags take the view; a public share takes the owner's modes", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let cookieName: string;
  let forgetModes: () => void;
  let suggestionsSettled: (userId: string) => Promise<void>;
  const dir = mkdtempSync(path.join(tmpdir(), "share-modes-"));
  const photo: Record<string, string> = {};

  const get = async (route: string, signedIn = true) => {
    const res = await app.inject({
      method: "GET",
      url: `/api${route}`,
      cookies: signedIn ? { [cookieName]: TOKEN } : {},
    });
    return { status: res.statusCode, body: res.headers["content-type"]?.includes("json") ? res.json() : null };
  };
  const setModes = async (modes: string) => {
    await db.query(`UPDATE users SET modes = $2 WHERE id = $1`, [OWNER, modes]);
    forgetModes();
  };
  const suggested = async (q: string) => {
    await get(`/places/suggested${q}`);
    await suggestionsSettled(OWNER);
    return (await get(`/places/suggested${q}`)).body.suggestions as Array<{ lat: number; count: number }>;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    ({ forgetModes } = await import("../lib/modes.js"));
    ({ suggestionsSettled } = await import("../places/suggestions.js"));

    await db.query(`DELETE FROM users WHERE id = $1`, [OWNER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'share-modes@test', 'x')`, [OWNER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      OWNER,
    ]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 915801, 'Communis visus', 'Share Plover', 'aves')`,
      [SPECIES],
    );
    await db.query(`INSERT INTO albums (id, user_id, name) VALUES ($1, $2, 'Family Trips')`, [ALBUM, OWNER]);
    await db.query(
      `INSERT INTO saved_spots (user_id, name, lat, lon, radius_m) VALUES ($1, 'Harbour Point', 10, 10, 50)`,
      [OWNER],
    );
    // A General photo, three days at one pier (a suggested place), and a Wildlife one, both in the
    // album, at the saved spot and tagged.
    const rows: Array<[string, "wildlife" | "general", number, number, string, string]> = [
      ["g", "general", 40, 20, "2026-05-01", "pier"],
      ["g2", "general", 40.0001, 20, "2026-05-02", "pier"],
      ["g3", "general", 40, 20.0001, "2026-05-03", "pier"],
      ["w", "wildlife", 10, 10, "2026-05-01", "plover"],
      ["gs", "general", 10, 10, "2026-05-01", "pier"],
    ];
    for (const [name, domain, lat, lon, day, tag] of rows) {
      const c = await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, species_id, fingerprint, lat, lon, taken_at, tags)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [
          OWNER,
          domain,
          domain === "wildlife" ? SPECIES : null,
          `share-modes-${name}`,
          lat,
          lon,
          `${day}T12:00:00Z`,
          [tag],
        ],
      );
      const thumb = path.join(dir, `${name}.webp`);
      writeFileSync(thumb, "webp");
      const p = await db.query<{ id: string }>(
        `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, $2, $2) RETURNING id`,
        [c.rows[0].id, thumb],
      );
      await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [p.rows[0].id, c.rows[0].id]);
      if (name === "g" || name === "w")
        await db.query(`INSERT INTO album_captures (album_id, capture_id) VALUES ($1, $2)`, [ALBUM, c.rows[0].id]);
      photo[name] = p.rows[0].id;
    }

    const { apiRoutes } = await import("../apiRoutes.js");
    app = Fastify();
    await app.register(cookie);
    await app.register(apiRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.query(`DELETE FROM users WHERE id = $1`, [OWNER]);
      await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
      await db.end();
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("suggests a General photo's place in All and General, not in Wildlife", async () => {
    await setModes("{wildlife,general}");
    const pier = (s: Array<{ lat: number }>) => s.some((x) => Math.round(x.lat) === 40);
    expect(pier(await suggested(""))).toBe(true);
    expect(pier(await suggested("?mode=all"))).toBe(true);
    expect(pier(await suggested("?mode=general"))).toBe(true);
    expect(pier(await suggested("?mode=wildlife"))).toBe(false);
  });

  it("counts a saved spot's photos and lists tags in the view's modes", async () => {
    await setModes("{wildlife,general}");
    const spot = async (q: string) =>
      ((await get(`/saved-spots${q}`)).body.spots as Array<{ name: string; photoCount: number }>).find(
        (s) => s.name === "Harbour Point",
      )?.photoCount;
    expect(await spot("")).toBe(2);
    expect(await spot("?mode=general")).toBe(1);
    expect(await spot("?mode=wildlife")).toBe(1);
    expect((await get("/captures/tags")).body.tags).toEqual(["pier", "plover"]);
    expect((await get("/captures/tags?mode=wildlife")).body.tags).toEqual(["plover"]);
    expect((await get("/captures/tags/manage?mode=general")).body.tags).toEqual([{ tag: "pier", count: 4 }]);
  });

  it("hides a shared album's General photo while the owner has General off, and brings it back", async () => {
    await setModes("{wildlife,general}");
    const created = await app.inject({
      method: "POST",
      url: `/api/albums/${ALBUM}/shares`,
      cookies: { [cookieName]: TOKEN },
      payload: {},
    });
    const { token } = created.json() as { token: string };
    const shown = async () =>
      ((await get(`/share/${token}`, false)).body.items as Array<{ photoId: string }>).map((i) => i.photoId).sort();
    const file = async (name: string) => (await get(`/share/${token}/photos/${photo[name]}/thumb`, false)).status;

    expect(await shown()).toEqual([photo.g, photo.w].sort());
    expect(await file("g")).toBe(200);

    await setModes("{wildlife}");
    expect(await shown()).toEqual([photo.w]);
    expect(await file("g")).toBe(404);
    expect(await file("w")).toBe(200);

    await setModes("{wildlife,general}");
    expect(await shown()).toEqual([photo.g, photo.w].sort());
    expect(await file("g")).toBe(200);
  });
});
