// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// A connected app's suggested tags on a vehicle photo show as chips: accepting one makes it the
// user's tag (and its file's), turning one down keeps a re-send from bringing it back, and a
// confirmed make or model from an app links the photo to the catalog.
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  return { user: "a99e7a65-0000-4000-8000-000000000001" };
});
const url = process.env.TEST_DATABASE_URL;
const USER = auth.user;
const sidecars = vi.hoisted(() => ({ synced: [] as string[] }));

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown }) => {
    request.user = { id: auth.user, email: "apptags@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});
vi.mock("../uploads/xmpSidecarSync.js", async (original) => ({
  ...(await original<typeof import("../uploads/xmpSidecarSync.js")>()),
  syncCaptureXmpSidecarsLogged: vi.fn(async (_u: string, id: string) => void sidecars.synced.push(id)),
}));
vi.mock("../uploads/managedFolders.js", async (original) => ({
  ...(await original<typeof import("../uploads/managedFolders.js")>()),
  refileCapture: vi.fn(async () => 0),
}));

describe.skipIf(!url)("a connected app's tags on vehicle photos", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let photo: string;
  let applySourceTags: typeof import("../captures/tagSources.js").applySourceTags;
  const A = "app:com.example.culler";
  const B = "app:com.example.other";

  const chips = async () =>
    (await app.inject({ method: "GET", url: `/api/vehicles/photos?captureId=${photo}` })).json().items[0];
  const suggestion = (payload: object) =>
    app.inject({ method: "POST", url: "/api/vehicles/photos/suggestion", payload: { captureId: photo, ...payload } });
  const tags = async () =>
    (await db.query<{ tags: string[] }>(`SELECT tags FROM captures_all WHERE id = $1`, [photo])).rows[0].tags;

  async function cleanup() {
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM api_keys WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
  }

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'apptags@test', 'x', '{vehicles}')`,
      [USER],
    );
    await db.query(
      `INSERT INTO api_keys (user_id, name, key_hash, permissions, plugin_id)
       VALUES ($1, 'Harbour Culler', 'apptags-hash', '{}', 'com.example.culler')`,
      [USER],
    );
    photo = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, fingerprint) VALUES ($1, 'vehicles', 'apptags-1') RETURNING id`,
        [USER],
      )
    ).rows[0].id;
    ({ applySourceTags } = await import("../captures/tagSources.js"));
    const { captureTagRoutes } = await import("../captures/tags.js");
    const { vehicleRoutes } = await import("./routes.js");
    app = Fastify();
    for (const routes of [captureTagRoutes, vehicleRoutes]) await app.register(routes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await cleanup();
    await db.end();
  });

  it("shows a suggested Car|46 from a paired app as a chip with the app's name", async () => {
    await applySourceTags(USER, photo, A, [{ facet: "Car", value: "46", state: "suggested" }]);
    await applySourceTags(USER, photo, B, [{ facet: "Team", value: "Harbour Racing", state: "suggested" }]);
    const p = await chips();
    expect(p.tags).toEqual([]);
    expect(p.suggestedTags).toEqual([
      { tag: "Car|46", sources: [{ source: A, name: "Harbour Culler" }] },
      { tag: "Team|Harbour Racing", sources: [{ source: B, name: null }] },
    ]);
  });

  it("accepting moves it into tags and the sidecar; Undo makes it a suggestion again", async () => {
    sidecars.synced.length = 0;
    await app.inject({
      method: "PATCH",
      url: "/api/captures/tags",
      payload: { captureIds: [photo], tags: ["Car|46"] },
    });
    expect(await tags()).toEqual(["Car|46"]);
    await vi.waitFor(() => expect(sidecars.synced).toContain(photo));
    expect((await chips()).suggestedTags.map((s: { tag: string }) => s.tag)).toEqual(["Team|Harbour Racing"]);
    await suggestion({ tag: "Car|46", action: "restore", sources: [A] });
    expect(await tags()).toEqual([]);
    expect((await chips()).suggestedTags.map((s: { tag: string }) => s.tag)).toEqual(["Car|46", "Team|Harbour Racing"]);
  });

  it("turning it down keeps a re-send from bringing it back, and leaves the other app's suggestion", async () => {
    const res = (await suggestion({ tag: "Car|46", action: "reject" })).json();
    expect(res.sources).toEqual([A]);
    const again = await applySourceTags(USER, photo, A, [{ facet: "Car", value: "46", state: "suggested" }]);
    expect(again?.[0]?.result).toBe("rejected");
    expect((await chips()).suggestedTags.map((s: { tag: string }) => s.tag)).toEqual(["Team|Harbour Racing"]);
    // Undo of the reject.
    await suggestion({ tag: "Car|46", action: "restore", sources: res.sources });
    expect((await chips()).suggestedTags).toHaveLength(2);
  });

  it("links an app's confirmed model to the catalog as the app's, and never over the user's no", async () => {
    const model = (
      await db.query<{ id: string }>(
        `SELECT m.id FROM vehicle_subjects m JOIN vehicle_subjects p ON p.id = m.parent_id
          WHERE m.kind = 'car' AND m.level = 'model' AND m.owner_user_id IS NULL LIMIT 1`,
      )
    ).rows[0].id;
    const names = (
      await db.query<{ make: string; model: string }>(
        `SELECT p.name AS make, m.name AS model FROM vehicle_subjects m JOIN vehicle_subjects p ON p.id = m.parent_id WHERE m.id = $1`,
        [model],
      )
    ).rows[0];
    const modelTag = { facet: "Model" as const, value: `${names.make} ${names.model}`, state: "confirmed" as const };
    await applySourceTags(USER, photo, A, [modelTag]);
    const linked = await db.query(
      `SELECT state, source FROM capture_vehicle_subjects WHERE capture_id = $1 AND subject_id = $2`,
      [photo, model],
    );
    expect(linked.rows).toEqual([{ state: "confirmed", source: "app" }]);

    await db.query(`UPDATE capture_vehicle_subjects SET state = 'rejected' WHERE capture_id = $1`, [photo]);
    await applySourceTags(USER, photo, A, []);
    await applySourceTags(USER, photo, A, [modelTag]);
    const after = await db.query(
      `SELECT state FROM capture_vehicle_subjects WHERE capture_id = $1 AND subject_id = $2`,
      [photo, model],
    );
    expect(after.rows).toEqual([{ state: "rejected" }]);
  });

  it("renaming a misspelt Model| tag links its photos to the catalog model it now names", async () => {
    const { id: model, name } = (
      await db.query<{ id: string; name: string }>(
        `SELECT m.id, p.name || ' ' || m.name AS name FROM vehicle_subjects m JOIN vehicle_subjects p ON p.id = m.parent_id
          WHERE m.kind = 'car' AND m.level = 'model' AND m.owner_user_id IS NULL LIMIT 1`,
      )
    ).rows[0];
    const typo = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, fingerprint, tags) VALUES ($1, 'vehicles', 'apptags-2', $2) RETURNING id`,
        [USER, ["Model|Qwzx Typo"]],
      )
    ).rows[0].id;
    const res = await app.inject({
      method: "PATCH",
      url: "/api/captures/tags/rename",
      payload: { from: "Model|Qwzx Typo", to: `Model|${name}` },
    });
    expect(res.json()).toEqual({ ok: true, updated: 1 });
    await vi.waitFor(async () =>
      expect(
        (
          await db.query(
            `SELECT state, source FROM capture_vehicle_subjects WHERE capture_id = $1 AND subject_id = $2`,
            [typo, model],
          )
        ).rows,
      ).toEqual([{ state: "confirmed", source: "user" }]),
    );
  });

  it("renaming or deleting a Model| tag takes the photo off the model it named", async () => {
    const [a, b] = (
      await db.query<{ id: string; name: string }>(
        `SELECT m.id, p.name || ' ' || m.name AS name FROM vehicle_subjects m JOIN vehicle_subjects p ON p.id = m.parent_id
          WHERE m.kind = 'car' AND m.level = 'model' AND m.owner_user_id IS NULL ORDER BY m.id LIMIT 2`,
      )
    ).rows;
    const car = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, fingerprint) VALUES ($1, 'vehicles', 'apptags-3') RETURNING id`,
        [USER],
      )
    ).rows[0].id;
    const linked = async () =>
      (
        await db.query<{ subject_id: string }>(
          `SELECT subject_id FROM capture_vehicle_subjects WHERE capture_id = $1 AND state = 'confirmed'`,
          [car],
        )
      ).rows.map((r) => r.subject_id);
    await app.inject({
      method: "PATCH",
      url: "/api/captures/tags",
      payload: { captureIds: [car], tags: [`Model|${a.name}`] },
    });
    expect(await linked()).toEqual([a.id]);

    await app.inject({
      method: "PATCH",
      url: "/api/captures/tags/rename",
      payload: { from: `Model|${a.name}`, to: `Model|${b.name}` },
    });
    await vi.waitFor(async () => expect(await linked()).toEqual([b.id]));

    await app.inject({ method: "DELETE", url: "/api/captures/tags", payload: { tag: `Model|${b.name}` } });
    await vi.waitFor(async () => expect(await linked()).toEqual([]));
  });

  it("deleting or renaming a confirmed suggestion's Model| tag puts it back to suggested", async () => {
    const [a, b] = (
      await db.query<{ id: string; name: string }>(
        `SELECT m.id, p.name || ' ' || m.name AS name FROM vehicle_subjects m JOIN vehicle_subjects p ON p.id = m.parent_id
          WHERE m.kind = 'car' AND m.level = 'model' AND m.owner_user_id IS NULL ORDER BY m.id LIMIT 2`,
      )
    ).rows;
    const car = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, fingerprint, tags) VALUES ($1, 'vehicles', 'apptags-4', $2) RETURNING id`,
        [USER, [`Model|${a.name}`]],
      )
    ).rows[0].id;
    const confirmA = () =>
      db.query(
        `INSERT INTO capture_vehicle_subjects (capture_id, subject_id, state, source, confidence)
         VALUES ($1, $2, 'confirmed', 'picture', 0.7)
         ON CONFLICT (capture_id, subject_id) DO UPDATE SET state = 'confirmed'`,
        [car, a.id],
      );
    const links = async () =>
      (
        await db.query<{ subject_id: string; state: string }>(
          `SELECT subject_id, state FROM capture_vehicle_subjects WHERE capture_id = $1 ORDER BY state, subject_id`,
          [car],
        )
      ).rows;
    await confirmA();

    await app.inject({ method: "DELETE", url: "/api/captures/tags", payload: { tag: `Model|${a.name}` } });
    await vi.waitFor(async () => expect(await links()).toEqual([{ subject_id: a.id, state: "suggested" }]));

    await db.query(`UPDATE captures_all SET tags = $2 WHERE id = $1`, [car, [`Model|${a.name}`]]);
    await confirmA();
    await app.inject({
      method: "PATCH",
      url: "/api/captures/tags/rename",
      payload: { from: `Model|${a.name}`, to: `Model|${b.name}` },
    });
    await vi.waitFor(async () =>
      expect(await links()).toEqual([
        { subject_id: b.id, state: "confirmed" },
        { subject_id: a.id, state: "suggested" },
      ]),
    );
  });
});
