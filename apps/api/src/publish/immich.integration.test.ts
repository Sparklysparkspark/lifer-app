// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The publish engine with the real Immich destination; fetch is faked, so nothing leaves the test.
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const OWNER = "eeeeeeee-0000-4000-8000-000000000b01";
const SPECIES = "eeeeeeee-0000-4000-8000-000000000b11";
const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/core/src/species/__fixtures__/on-device-parity/photos",
);

const calls: string[] = [];
let uploadStatus = 201;
async function fakeImmich(input: string | URL, init: RequestInit = {}): Promise<Response> {
  const key = `${init.method ?? "GET"} ${new URL(String(input)).pathname}`;
  calls.push(key);
  if (key === "GET /api/server/version") return Response.json({ major: 4, minor: 0, patch: 1 });
  if (key === "GET /api/users/me") return Response.json({ id: "u", email: "a@example.com" });
  if (key === "POST /api/assets/bulk-upload-check") {
    const { assets } = JSON.parse(String(init.body)) as { assets: { id: string }[] };
    // Immich already has the first moment's copy; nothing else.
    return Response.json({
      results: assets.map((a) =>
        a.id === first
          ? { id: a.id, action: "reject", reason: "duplicate", assetId: "asset-dup" }
          : { id: a.id, action: "accept" },
      ),
    });
  }
  if (key === "POST /api/assets")
    return Response.json({ id: "asset-new", status: "created" }, { status: uploadStatus });
  return new Response("{}", { status: 404 });
}
let first = "";

describe.skipIf(!url)("publish to Immich", () => {
  let db: pg.Pool;
  let dataDir: string;
  let run: typeof import("./run.js");
  let destination: typeof import("./destination.js");
  let destId: string;
  const files = readdirSync(FIXTURES).filter((f) => f.endsWith(".jpg"));

  async function addMoment(name: string, n: number): Promise<string> {
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, species_id, fingerprint, domain) VALUES ($1, $2, $3, 'wildlife') RETURNING id`,
        [OWNER, SPECIES, `publish-immich-${name}`],
      )
    ).rows[0].id;
    const src = path.join(dataDir, "library", `${name}.jpg`);
    copyFileSync(path.join(FIXTURES, files[n % files.length]), src);
    await db.query(
      `INSERT INTO originals (capture_id, user_id, kind, ref_type, ref, managed, content_hash, file_size)
       VALUES ($1, $2, 'jpeg', 'path', $3, false, $4, 1)`,
      [id, OWNER, src, `sha256-immich-${name}`],
    );
    return id;
  }

  async function publish() {
    const job = run.publishJob(destId);
    expect(run.requestPublish((await destination.loadDestination(destId, OWNER))!)).toBe(true);
    await job.settled();
    return job.status;
  }

  const ledger = async () =>
    (
      await db.query<{ capture_id: string; remote_ref: string }>(
        `SELECT capture_id, remote_ref FROM publish_ledger WHERE destination_id = $1`,
        [destId],
      )
    ).rows;

  async function cleanup() {
    await db.query(`DELETE FROM users WHERE id = $1`, [OWNER]);
    await db.query(`DELETE FROM sync_tombstones WHERE user_id = $1`, [OWNER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-publish-immich-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "1";
    process.env.LIFER_APP_BUILD = "beaver";
    mkdirSync(path.join(dataDir, "library"));
    vi.stubGlobal("fetch", vi.fn(fakeImmich));
    db = new pg.Pool({ connectionString: url });
    run = await import("./run.js");
    destination = await import("./destination.js");
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash, modes) VALUES ($1, $2, 'x', '{wildlife,general}')`, [
      OWNER,
      "publish-immich@test",
    ]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 930201, 'Testus immichus', 'Publish Immich Bird', 'aves')`,
      [SPECIES],
    );
    const { saveLink } = await import("../integrations/immich/sync.js");
    await saveLink(OWNER, { serverUrl: "http://192.168.1.50:2283", apiKey: "immich-key", serverVersion: "4.0.1" });
    destId = (
      await db.query<{ id: string }>(
        `INSERT INTO publish_destinations (user_id, kind, name, config, confirmed_at)
         VALUES ($1, 'immich', 'Family Immich', '{"albums": false}', now()) RETURNING id`,
        [OWNER],
      )
    ).rows[0].id;
    first = await addMoment("dup", 0);
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    await cleanup();
    await db.end();
    rmSync(dataDir, { recursive: true, force: true });
  }, 60_000);

  it("takes a copy Immich already has into the ledger without uploading it", async () => {
    const status = await publish();
    expect(status.error).toBeNull();
    expect(status.result).toMatchObject({ state: "sent", counts: { alreadyThere: 1, sent: 0 } });
    expect(calls).not.toContain("POST /api/assets");
    expect(await ledger()).toEqual([{ capture_id: first, remote_ref: "asset-dup" }]);
  });

  it("a key refused mid-run ends failed with the key message and keeps the ledger", async () => {
    await addMoment("new", 1);
    uploadStatus = 401;
    const status = await publish();
    expect(status.error).toBe("Immich didn't accept the API key.");
    const row = await db.query(`SELECT last_state, last_reason FROM publish_destinations WHERE id = $1`, [destId]);
    expect(row.rows[0]).toEqual({ last_state: "failed", last_reason: "Immich didn't accept the API key." });
    expect(await ledger()).toEqual([{ capture_id: first, remote_ref: "asset-dup" }]);
  });
});
