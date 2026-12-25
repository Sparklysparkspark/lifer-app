// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Vehicle photos live beside wildlife but never reach the life list, rarity counts, regions or
// iNaturalist; the Vehicles page groups, searches and confirms, confirmed makes and models become
// keywords, and none of it is there while Vehicles is off.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  return { user: "abcabcab-0000-4000-8000-00000000ce01" };
});

const url = process.env.TEST_DATABASE_URL;
const USER = "abcabcab-0000-4000-8000-00000000ce01";
const OTHER = "abcabcab-0000-4000-8000-00000000ce02";
const SP = "abcabcab-0000-4000-8000-00000000ce0a";

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown }) => {
    request.user = { id: auth.user, email: "vehicles@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});
// Files follow in the background; these count what was queued.
vi.mock("../uploads/managedFolders.js", async (original) => ({
  ...(await original<typeof import("../uploads/managedFolders.js")>()),
  refileCapture: vi.fn(async () => {
    await new Promise((r) => setTimeout(r, 0));
    return 0;
  }),
}));
vi.mock("../uploads/xmpSidecarSync.js", async (original) => ({
  ...(await original<typeof import("../uploads/xmpSidecarSync.js")>()),
  syncCaptureXmpSidecarsLogged: vi.fn(async () => {}),
}));

describe.skipIf(!url)("vehicles beside wildlife", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;
  let n = 0;
  let regionId: string | null = null;

  const get = async (route: string) => (await app.inject({ method: "GET", url: `/api${route}` })).json();
  const post = (route: string, payload: object) => app.inject({ method: "POST", url: `/api${route}`, payload });

  /** A visible capture with one photo; a vehicle when species is null. */
  async function capture(
    species: string | null,
    takenAt = "2026-05-01T12:00:00Z",
    tags: string[] = [],
    user = USER,
    tripId: string | null = null,
  ) {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, species_id, domain, fingerprint, taken_at, region_id, tags, trip_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [user, species, species ? "wildlife" : "vehicles", `vehicles-${n++}`, takenAt, regionId, tags, tripId],
    );
    const p = await db.query<{ id: string }>(
      `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, '/nowhere/d.webp', '/nowhere/t.webp') RETURNING id`,
      [c.rows[0].id],
    );
    await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [p.rows[0].id, c.rows[0].id]);
    // A JPEG original makes it a keeper in Stats.
    await db.query(
      `INSERT INTO originals (user_id, capture_id, kind, ref_type, ref, managed, content_hash, file_size)
       VALUES ($1, $2, 'jpeg', 'path', '/nowhere/o.jpg', false, $3, 1)`,
      [user, c.rows[0].id, `vehicles-hash-${n}`],
    );
    return c.rows[0].id;
  }
  /** Many bare vehicle captures at once, `tag(i)` giving each one's tags. */
  async function many(count: number, tag: (i: string) => string = () => "'{}'::text[]") {
    const res = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, domain, fingerprint, taken_at, tags)
       SELECT $1, 'vehicles', 'bulk-' || $2 || '-' || i, '2026-01-01'::timestamptz + i * interval '1 minute',
              ${tag("i")}
         FROM generate_series(1, $3::int) i RETURNING id`,
      [USER, n++, count],
    );
    return res.rows.map((r) => r.id);
  }
  const subjectId = async (name: string) =>
    (
      await db.query<{ id: string }>(`SELECT id FROM vehicle_subjects WHERE name = $1 AND owner_user_id IS NULL`, [
        name,
      ])
    ).rows[0].id;
  const tagsOf = async (id: string) =>
    (await db.query<{ tags: string[] }>(`SELECT tags FROM captures_all WHERE id = $1`, [id])).rows[0].tags;
  const setModes = async (modes: string) => {
    await db.query(`UPDATE users SET modes = $2 WHERE id = $1`, [USER, modes]);
    (await import("../lib/modes.js")).forgetModes();
  };

  async function cleanup() {
    await db.query(`DELETE FROM user_species WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM captures_all WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM trips WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SP]);
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "lifer-vehicles-"));
    process.env.DATA_DIR = dir;
    process.env.APP_DATA_DIR = path.join(dir, "app-data");
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES
         ($1, 'vehicles@test', 'x', '{wildlife,vehicles}'), ($2, 'vehicles-other@test', 'x', '{vehicles}')`,
      [USER, OTHER],
    );
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class) VALUES ($1, 9723991, 'Testus vehiculi', 'Road Bird', 'aves')`,
      [SP],
    );
    regionId = (await db.query<{ id: string }>(`SELECT id FROM regions LIMIT 1`)).rows[0]?.id ?? null;
    const { collectionRoutes } = await import("../collection/routes.js");
    const { regionRoutes } = await import("../regions/routes.js");
    const { inaturalistRoutes } = await import("../inaturalist/routes.js");
    const { statsRoutes } = await import("../stats/routes.js");
    const { captureTagRoutes } = await import("../captures/tags.js");
    const { settingsRoutes } = await import("../settings/routes.js");
    const { vehicleRoutes } = await import("./routes.js");
    app = Fastify();
    for (const routes of [
      collectionRoutes,
      regionRoutes,
      inaturalistRoutes,
      statsRoutes,
      captureTagRoutes,
      settingsRoutes,
      vehicleRoutes,
    ])
      await app.register(routes, { prefix: "/api" });
    await app.ready();
  });

  beforeEach(async () => {
    auth.user = USER;
    await db.query(`DELETE FROM captures_all WHERE user_id = ANY($1) AND domain = 'vehicles'`, [[USER, OTHER]]);
    await db.query(`UPDATE users SET mode_filing_rules = '{}' WHERE id = $1`, [USER]);
    await setModes("{wildlife,vehicles}");
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await app?.close();
    await cleanup();
    await db.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps a species only on wildlife photos and a vehicle out of the wildlife view", async () => {
    await expect(
      db.query(
        `INSERT INTO captures_all (user_id, species_id, domain, fingerprint) VALUES ($1, $2, 'vehicles', 'x1')`,
        [USER, SP],
      ),
    ).rejects.toThrow(/captures_all_species_by_domain/);
    await expect(db.query(`INSERT INTO captures_all (user_id, fingerprint) VALUES ($1, 'x2')`, [USER])).rejects.toThrow(
      /captures_all_species_by_domain/,
    );
    const car = await capture(null);
    expect((await db.query(`SELECT 1 FROM captures WHERE id = $1`, [car])).rows).toHaveLength(0);
    expect((await db.query(`SELECT 1 FROM library_captures WHERE id = $1`, [car])).rows).toHaveLength(1);
  });

  it("never counts a vehicle in the life list, regions or iNaturalist's To send", async () => {
    const { markCollected } = await import("../lib/userSpecies.js");
    const { pool } = await import("@lifer/core/db.js");
    const bird = await capture(SP);
    const photo = (await db.query(`SELECT current_photo_id FROM captures_all WHERE id = $1`, [bird])).rows[0];
    await markCollected(pool, USER, SP, photo.current_photo_id, "2026-05-01");
    const before = {
      count: await get("/collection/count"),
      keepers: (await get("/stats")).totalKeepers,
      toSend: (await get("/inaturalist/import")).totalCount,
      taxa: regionId ? (await get(`/regions/${regionId}/photographed-taxa`)).taxa : [],
    };
    for (let i = 0; i < 3; i++) await capture(null);

    expect(await get("/collection/count")).toEqual(before.count);
    // Stats in All count every mode that's on.
    expect((await get("/stats")).totalKeepers).toBe(before.keepers + 3);
    expect((await get("/inaturalist/import")).totalCount).toBe(before.toSend);
    if (regionId) expect((await get(`/regions/${regionId}/photographed-taxa`)).taxa).toEqual(before.taxa);
  });

  it("is not there while Vehicles is off", async () => {
    await setModes("{wildlife}");
    const f40 = await subjectId("F40");
    const car = await capture(null);
    for (const route of ["/vehicles/groups?by=make", "/vehicles/photos", "/vehicles/catalog?q=f"])
      expect((await app.inject({ method: "GET", url: `/api${route}` })).statusCode).toBe(404);
    expect((await post("/vehicles/catalog", { kind: "car", name: "X" })).statusCode).toBe(404);
    expect(
      (await post("/vehicles/photos/subject", { captureIds: [car], subjectId: f40, action: "confirm" })).statusCode,
    ).toBe(404);
    const put = await app.inject({
      method: "PUT",
      url: "/api/settings/vehicles",
      payload: { vehicleKinds: ["train"], vehiclePreset: "trainSpotter" },
    });
    expect(put.statusCode).toBe(404);
    expect(await get("/settings")).not.toHaveProperty("vehicleKinds");

    await setModes("{wildlife,vehicles}");
    expect(await get("/settings")).toMatchObject({
      vehicleKinds: ["car", "aircraft", "boat", "train"],
      vehiclePreset: "spotter",
    });
    const saved = await app.inject({
      method: "PUT",
      url: "/api/settings/vehicles",
      payload: { vehicleKinds: ["train"], vehiclePreset: "trainSpotter" },
    });
    expect(saved.json()).toEqual({ vehicleKinds: ["train"], vehiclePreset: "trainSpotter" });
    expect(await get("/settings")).toMatchObject({ vehicleKinds: ["train"], vehiclePreset: "trainSpotter" });
    await db.query(`UPDATE users SET vehicle_kinds = DEFAULT, vehicle_preset = DEFAULT WHERE id = $1`, [USER]);
  });

  it("groups vehicle photos by any axis and finds them by name, synonym or facet", async () => {
    const ferrari = await capture(null, "2025-06-01T12:00:00Z", ["Event|Le Mans 2025", "Car number|46"]);
    const porsche = await capture(null, "2026-06-01T12:00:00Z", ["Event|Le Mans 2026"]);
    const unknown = await capture(null, "2026-07-01T12:00:00Z");
    await db.query(
      `INSERT INTO capture_vehicle_subjects (capture_id, subject_id, state, source, confidence) VALUES
         ($1, $2, 'suggested', 'picture', 0.6), ($3, $4, 'confirmed', 'user', NULL)`,
      [ferrari, await subjectId("488 GTB"), porsche, await subjectId("911")],
    );

    const makes = await get("/vehicles/groups?by=make");
    expect(makes.total).toBe(3);
    // The old "Car number" key reads as the contract's "Car".
    expect(makes.facets).toEqual(["Car", "Event"]);
    expect(makes.groups.map((g: { label: string }) => g.label)).toEqual(["Ferrari", "Porsche", ""]);
    expect(makes.groups.at(-1)).toMatchObject({ value: "none", count: 1 });
    expect((await get("/vehicles/groups?by=facet:Car")).groups[0]).toMatchObject({ value: "46", count: 1 });

    const events = await get("/vehicles/groups?by=facet:Event");
    expect(events.groups.map((g: { value: string }) => g.value).sort()).toEqual([
      "Le Mans 2025",
      "Le Mans 2026",
      "none",
    ]);

    const ids = async (query: string) =>
      (await get(`/vehicles/photos?${query}`)).items.map((i: { captureId: string }) => i.captureId);
    expect(await ids("q=ferrari")).toEqual([ferrari]);
    expect(await ids("q=992")).toEqual([porsche]); // a synonym of the 911
    expect(await ids("q=le%20mans%202026")).toEqual([porsche]);
    expect(await ids("q=46")).toEqual([ferrari]);
    expect(await ids(`by=make&value=none`)).toEqual([unknown]);
    // Newest first within each group of the second axis, groups biggest first.
    expect(await ids("then=year")).toEqual([unknown, porsche, ferrari]);

    const photos = (await get("/vehicles/photos?q=ferrari")).items;
    expect(photos[0].subjects).toEqual([
      expect.objectContaining({ name: "Ferrari 488 GTB", state: "suggested", source: "picture", kind: "car" }),
    ]);
  });

  it("groups by the event a photo is in when it has no Event tag", async () => {
    const trip = (
      await db.query<{ id: string }>(
        `INSERT INTO trips (user_id, name, kind, source_folder, destination_folder)
         VALUES ($1, 'Silverstone Trackday 2026', 'event', '/nowhere', '/nowhere') RETURNING id`,
        [USER],
      )
    ).rows[0].id;
    const inEvent = await capture(null, undefined, [], USER, trip);
    await capture(null, undefined, ["Event|Harbour Regatta"], USER, trip);
    const values = (await get("/vehicles/groups?by=facet:Event")).groups.map((g: { value: string }) => g.value);
    expect(values.sort()).toEqual(["Harbour Regatta", "Silverstone Trackday 2026"]);
    // The viewer reads one photo, with its event.
    const one = await get(`/vehicles/photos?captureId=${inEvent}`);
    expect(one.items).toEqual([
      expect.objectContaining({ captureId: inEvent, event: { id: trip, name: "Silverstone Trackday 2026" } }),
    ]);
  });

  it("confirms, rejects and takes back what a photo shows, for many photos at once", async () => {
    const a = await capture(null);
    const b = await capture(null);
    const f40 = await subjectId("F40");
    const roma = await subjectId("Roma");
    await db.query(
      `INSERT INTO capture_vehicle_subjects (capture_id, subject_id, state, source, confidence) VALUES ($1, $2, 'suggested', 'picture', 0.4)`,
      [a, roma],
    );
    const states = async (id: string) =>
      (
        await db.query(`SELECT subject_id, state FROM capture_vehicle_subjects WHERE capture_id = $1 ORDER BY state`, [
          id,
        ])
      ).rows.map((r) => [r.subject_id, r.state]);
    const shown = async (q: string) =>
      (await get(`/vehicles/photos?q=${q}`)).items.flatMap((i: { subjects: { name: string }[] }) =>
        i.subjects.map((s) => s.name),
      );

    expect(
      (await post("/vehicles/photos/subject", { captureIds: [a, b], subjectId: f40, action: "confirm" })).json(),
    ).toEqual({ updated: 2, confirmed: [a, b], replaced: [] });
    // Confirming hides the other suggestion; Undo brings it back.
    expect(await states(a)).toEqual([
      [f40, "confirmed"],
      [roma, "suggested"],
    ]);
    expect(await shown("f40")).toEqual(["Ferrari F40", "Ferrari F40"]);
    await post("/vehicles/photos/subject", { captureIds: [a], subjectId: f40, action: "reset" });
    expect(await states(a)).toEqual([[roma, "suggested"]]);
    expect(await shown("roma")).toEqual(["Ferrari Roma"]);
    await post("/vehicles/photos/subject", { captureIds: [b], subjectId: f40, action: "reject" });
    expect(await states(b)).toEqual([[f40, "rejected"]]);
    // A rejected answer is no longer shown or grouped, and its keywords left.
    expect((await get("/vehicles/photos?q=f40")).items).toEqual([]);
    expect(await tagsOf(b)).toEqual([]);

    // A wildlife photo can't be given a vehicle.
    const bird = await capture(SP);
    expect(
      (await post("/vehicles/photos/subject", { captureIds: [bird], subjectId: f40, action: "confirm" })).json(),
    ).toMatchObject({ updated: 0 });
  });

  it("confirming another vehicle takes back the earlier one, and Undo puts both back", async () => {
    const a = await capture(null);
    const b = await capture(null);
    const f40 = await subjectId("F40");
    const roma = await subjectId("Roma");
    const a320neo = await subjectId("A320neo");
    // a: the picture's Roma was confirmed; b: the user had named it an F40.
    await db.query(
      `INSERT INTO capture_vehicle_subjects (capture_id, subject_id, state, source, confidence)
       VALUES ($1, $2, 'confirmed', 'picture', 0.7), ($3, $4, 'confirmed', 'user', NULL)`,
      [a, roma, b, f40],
    );
    const states = async (id: string) =>
      (
        await db.query(
          `SELECT subject_id, state, source FROM capture_vehicle_subjects WHERE capture_id = $1 ORDER BY subject_id`,
          [id],
        )
      ).rows.map((r) => [r.subject_id, r.state, r.source].join(" "));
    const beforeA = await states(a);
    const beforeB = await states(b);

    const res = (
      await post("/vehicles/photos/subject", { captureIds: [a, b], subjectId: a320neo, action: "confirm" })
    ).json();
    expect(res.confirmed.sort()).toEqual([a, b].sort());
    expect(res.replaced).toEqual(
      expect.arrayContaining([
        { subjectId: roma, captureIds: [a] },
        { subjectId: f40, captureIds: [b] },
      ]),
    );
    expect(await states(a)).toEqual([`${a320neo} confirmed user`, `${roma} suggested picture`].sort());
    expect(await states(b)).toEqual([`${a320neo} confirmed user`]);
    expect((await tagsOf(a)).sort()).toEqual(["Make|Airbus", "Model|Airbus A320neo"]);

    // Undo, as the web does it: reset the new one, restore each taken back.
    await post("/vehicles/photos/subject", { captureIds: res.confirmed, subjectId: a320neo, action: "reset" });
    for (const r of res.replaced)
      await post("/vehicles/photos/subject", { captureIds: r.captureIds, subjectId: r.subjectId, action: "restore" });
    expect(await states(a)).toEqual(beforeA);
    expect(await states(b)).toEqual(beforeB);
    expect(await tagsOf(b)).toEqual(["Make|Ferrari", "Model|Ferrari F40"]);

    // Confirming what's already confirmed takes nothing back and has nothing to undo.
    expect(
      (await post("/vehicles/photos/subject", { captureIds: [b], subjectId: f40, action: "confirm" })).json(),
    ).toEqual({ updated: 1, confirmed: [], replaced: [] });
  });

  it("adds a detail to many photos and Undo takes it off only those that lacked it", async () => {
    const had = await capture(null, undefined, ["Event|Harbour Regatta"]);
    const lacked = await capture(null);
    const elsewhere = await capture(null, undefined, ["Event|Harbour Regatta"]);
    const added = (
      await app.inject({
        method: "PATCH",
        url: "/api/captures/tags",
        payload: { captureIds: [had, lacked], tags: ["Event|Harbour Regatta"] },
      })
    ).json().added;
    expect(added).toEqual([lacked]);
    await app.inject({
      method: "DELETE",
      url: "/api/captures/tags",
      payload: { tag: "Event|Harbour Regatta", captureIds: added },
    });
    expect(await tagsOf(lacked)).toEqual([]);
    expect(await tagsOf(had)).toEqual(["Event|Harbour Regatta"]);
    expect(await tagsOf(elsewhere)).toEqual(["Event|Harbour Regatta"]);
  });

  it("writes a confirmed make and model as keywords, into the files too, and takes them out again", async () => {
    const { syncCaptureXmpSidecarsLogged, captureWriteData } = await import("../uploads/xmpSidecarSync.js");
    const id = await capture(null, undefined, ["Registration|G-EUPT"]);
    const file = path.join(dir, "IMG_0320.jpg");
    writeFileSync(file, "bytes");
    await db.query(`UPDATE originals SET managed = true, ref = $2 WHERE capture_id = $1`, [id, file]);
    const a320neo = await subjectId("A320neo");

    await post("/vehicles/photos/subject", { captureIds: [id], subjectId: a320neo, action: "confirm" });
    const added = ["Make|Airbus", "Model|Airbus A320neo", "Registration|G-EUPT"];
    expect((await tagsOf(id)).sort()).toEqual(added);
    expect((await captureWriteData(USER, id))?.data.tags?.sort()).toEqual(added);
    await vi.waitFor(() => expect(syncCaptureXmpSidecarsLogged).toHaveBeenCalledWith(USER, id));
    // The confirm is the user's word, so a connected app's re-send can't take the keywords away.
    const sources = async () =>
      (await db.query(`SELECT tag, source, state FROM capture_tag_sources WHERE capture_id = $1 ORDER BY tag`, [id]))
        .rows;
    expect(await sources()).toEqual([
      { tag: "Make|Airbus", source: "user", state: "confirmed" },
      { tag: "Model|Airbus A320neo", source: "user", state: "confirmed" },
    ]);

    await post("/vehicles/photos/subject", { captureIds: [id], subjectId: a320neo, action: "reset" });
    expect(await sources()).toEqual([]);
    expect(await tagsOf(id)).toEqual(["Registration|G-EUPT"]);
    expect((await captureWriteData(USER, id))?.data.tags).toEqual(["Registration|G-EUPT"]);
  });

  it("links a typed Make| or Model| tag to the catalog, and leaves an unknown one a plain tag", async () => {
    const porsche = await capture(null);
    const other = await capture(null);
    const patch = (id: string, tags: string[]) =>
      app.inject({ method: "PATCH", url: `/api/captures/${id}/tags`, payload: { tags } });
    await patch(porsche, ["Make|Porsche"]);
    await patch(other, ["Make|Unknownco"]);
    const links = async (id: string) =>
      (await db.query(`SELECT subject_id, state FROM capture_vehicle_subjects WHERE capture_id = $1`, [id])).rows;
    expect(await links(porsche)).toEqual([{ subject_id: await subjectId("Porsche"), state: "confirmed" }]);
    expect(await links(other)).toEqual([]);
    expect(await tagsOf(other)).toEqual(["Make|Unknownco"]);
  });

  it("confirms 6,000 photos at once and refiles them in the background", async () => {
    const { MODE_FILING_PRESETS } = await import("@lifer/shared");
    const { refileCapture } = await import("../uploads/managedFolders.js");
    const rules = MODE_FILING_PRESETS.vehicles!.find((p) => p.id === "makeAndModel")!.rules;
    await db.query(`UPDATE users SET mode_filing_rules = jsonb_build_object('vehicles', $2::jsonb) WHERE id = $1`, [
      USER,
      JSON.stringify(rules),
    ]);
    const ids = await many(6000);
    const res = await post("/vehicles/photos/subject", {
      captureIds: ids,
      subjectId: await subjectId("A320neo"),
      action: "confirm",
    });
    expect(res.json()).toMatchObject({ updated: 6000 });
    expect(vi.mocked(refileCapture).mock.calls.length).toBeLessThan(6000);
    await vi.waitFor(() => expect(refileCapture).toHaveBeenCalledTimes(6000), { timeout: 60_000 });

    // Without a vehicle level in the rule, nothing is refiled.
    vi.clearAllMocks();
    await db.query(`UPDATE users SET mode_filing_rules = '{}' WHERE id = $1`, [USER]);
    await post("/vehicles/photos/subject", {
      captureIds: ids.slice(0, 10),
      subjectId: await subjectId("F40"),
      action: "confirm",
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(refileCapture).not.toHaveBeenCalled();
  }, 90_000);

  it("groups 60,000 vehicle photos with 300 car numbers within the perf budget", async () => {
    await many(60_000, (i) => `ARRAY['Car|' || (${i} % 300)]`);
    await get("/vehicles/groups?by=facet:Car"); // warm
    const started = performance.now();
    const res = await get("/vehicles/groups?by=facet:Car");
    const took = performance.now() - started;
    expect(res.total).toBe(60_000);
    expect(res.groups).toHaveLength(300);
    // Numbers in number order.
    expect(res.groups.slice(9, 12).map((g: { label: string }) => g.label)).toEqual(["9", "10", "11"]);
    expect(took).toBeLessThan(2000);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1 AND domain = 'vehicles'`, [USER]);
  }, 120_000);

  it("adds the user's own catalog entries under a make, found like any other, and no one else's", async () => {
    const ferrari = await subjectId("Ferrari");
    const made = (await post("/vehicles/catalog", { kind: "car", name: "  12Cilindri ", parentId: ferrari })).json();
    expect(made).toMatchObject({ name: "Ferrari 12Cilindri", level: "model", own: true });
    const again = (await post("/vehicles/catalog", { kind: "car", name: "12cilindri", parentId: ferrari })).json();
    expect(again.id).toBe(made.id);
    expect((await get("/vehicles/catalog?q=12cil")).entries.map((e: { id: string }) => e.id)).toEqual([made.id]);
    expect((await post("/vehicles/catalog", { kind: "aircraft", name: "X", parentId: ferrari })).statusCode).toBe(400);
    const train = (await post("/vehicles/catalog", { kind: "train", name: "Harbour Tramworks" })).json();
    expect(train).toMatchObject({ level: "manufacturer", own: true });
    await capture(null, undefined, ["Event|Harbour Regatta"]);

    // A second account sees none of the first's entries or photos.
    auth.user = OTHER;
    expect((await get("/vehicles/catalog?q=12cil")).entries).toEqual([]);
    expect((await get("/vehicles/groups?by=make")).total).toBe(0);
    expect((await get("/vehicles/photos")).items).toEqual([]);
    expect((await post("/vehicles/catalog", { kind: "car", name: "Y", parentId: made.id })).json().error).toBe(
      "Unknown make",
    );
  });
});
