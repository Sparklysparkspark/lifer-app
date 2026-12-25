// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database. The push job end
// to end against a stand-in server: a photo that can't be uploaded fails the job and stays due.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { wildlifeOn } from "../testSupport/testModes.js";

vi.hoisted(() => {
  process.env.APP_DATA_DIR = `${process.env.TMPDIR ?? "/tmp"}/lifer-push-run-${process.pid}`;
});

const url = process.env.TEST_DATABASE_URL;
const SPECIES = "eeeeeeee-0000-4000-8000-00000000086a";
const CAPTURE = "eeeeeeee-0000-4000-8000-000000000861";
const SERVER_SPECIES = "eeeeeeee-0000-4000-8000-00000000086b";
const GENERAL = "eeeeeeee-0000-4000-8000-000000000862";
const GENERAL_ON_SERVER = "eeeeeeee-0000-4000-8000-000000000863";

// Room for the jobs' 20 s waits, so a slow push fails on its wait, not the test clock.
describe.skipIf(!url || !wildlifeOn)("push job", { timeout: 25_000 }, () => {
  let db: pg.Pool;
  let server: Server;
  const dir = process.env.APP_DATA_DIR!;
  const pushed: string[] = [];
  const markBatches: number[] = [];
  /** The import forms the stand-in took, as raw multipart text. */
  const imports: string[] = [];
  const urls: string[] = [];
  let userId = "";
  let syncProtocol: number | undefined;

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    mkdirSync(dir, { recursive: true });
    // Answers as the linked server, says it lacks every capture, and takes uploads in one piece.
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        urls.push(req.url ?? "");
        res.setHeader("content-type", "application/json");
        if (req.url === "/health")
          return res.end(JSON.stringify({ instanceId: "push-run-test", ...(syncProtocol && { syncProtocol }) }));
        if (req.url === "/api/sync/push") {
          const { captures, userSpecies } = JSON.parse(body) as {
            captures: { id: string; scientificName: string }[];
            userSpecies?: unknown[];
          };
          pushed.push(...captures.map((c) => c.id));
          if (userSpecies?.length) markBatches.push(userSpecies.length);
          return res.end(
            JSON.stringify({
              outcomes: captures.map((c) => ({ id: c.id, status: "needs-file" })),
              speciesIds: Object.fromEntries(captures.map((c) => [c.scientificName, SERVER_SPECIES])),
              userSpecies: 0,
              deleted: 0,
            }),
          );
        }
        if (req.method === "POST" && req.url === "/api/uploads/tus") {
          res.writeHead(201, { location: "/api/uploads/tus/one" });
          return res.end();
        }
        if (req.method === "PATCH" && req.url === "/api/uploads/tus/one") {
          res.writeHead(204, { "upload-offset": String(Buffer.byteLength(body)) });
          return res.end();
        }
        if (req.method === "POST" && req.url === "/api/uploads") {
          imports.push(body);
          return res.end(JSON.stringify({ captureId: GENERAL_ON_SERVER }));
        }
        res.statusCode = 500;
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    writeFileSync(
      path.join(dir, "server-link.json"),
      JSON.stringify({ instanceId: "push-run-test", token: "t", urls: [`http://127.0.0.1:${port}`] }),
    );
    const { getOrCreateLocalUser } = await import("../auth/session.js");
    userId = (await getOrCreateLocalUser()).id;
    await db.query(
      `INSERT INTO species (id, scientific_name, common_name, taxon_class, gbif_key) VALUES ($1, 'Zzpushrun testus', 'Run Bird', 'aves', 980861)
       ON CONFLICT (id) DO NOTHING`,
      [SPECIES],
    );
    await db.query(
      `INSERT INTO captures_all (id, user_id, species_id, fingerprint) VALUES ($1, $2, $3, 'push-run') ON CONFLICT (id) DO NOTHING`,
      [CAPTURE, userId, SPECIES],
    );
    await db.query(
      `INSERT INTO captures_all (id, user_id, domain, fingerprint) VALUES ($1, $2, 'general', 'push-run-general') ON CONFLICT (id) DO NOTHING`,
      [GENERAL, userId],
    );
    const generalFile = path.join(dir, "general.jpg");
    writeFileSync(generalFile, "not really a jpeg");
    await db.query(
      `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, content_hash, file_size)
       VALUES ($1, 'jpeg', 'path', $2, true, 'push-run-general', 17)`,
      [GENERAL, generalFile],
    );
    // More marks than the server takes in one request.
    await db.query(
      `INSERT INTO species (scientific_name, common_name, taxon_class, gbif_key)
       SELECT 'Zzpushchunk ' || n, 'Chunk', 'aves', 980900000 + n FROM generate_series(1, 5001) n`,
    );
    await db.query(
      `INSERT INTO user_species (user_id, species_id, is_target)
       SELECT $1, id, true FROM species WHERE scientific_name LIKE 'Zzpushchunk %'`,
      [userId],
    );
  });

  afterAll(async () => {
    server?.close();
    if (db) {
      await db.query(`DELETE FROM originals WHERE capture_id = $1`, [GENERAL]);
      await db.query(`DELETE FROM captures_all WHERE id = ANY($1)`, [[CAPTURE, GENERAL]]);
      await db.query(`DELETE FROM sync_tombstones WHERE ref = $1`, [CAPTURE]);
      await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
      await db.query(
        `DELETE FROM user_species WHERE species_id IN (SELECT id FROM species WHERE scientific_name LIKE 'Zzpushchunk %')`,
      );
      await db.query(`DELETE FROM sync_tombstones WHERE kind = 'user_species' AND ref LIKE 'Zzpushchunk %'`);
      await db.query(`DELETE FROM species WHERE scientific_name LIKE 'Zzpushchunk %'`);
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
    // Deleting the 5,001 marking species cascades through every species table.
  }, 60_000);

  it("fails the job when a photo can't be uploaded, and keeps it due", async () => {
    const { pushJob, startPush } = await import("./push.js");
    expect(startPush()).toBe(true);
    await vi.waitFor(() => expect(pushJob.status.running).toBe(false), { timeout: 20_000, interval: 50 });
    expect(pushed).toContain(CAPTURE);
    expect(pushJob.status.error).toMatch(
      /^\d+ photos? couldn't be sent to the server and will be tried again at the next sync$/,
    );
    const row = (
      await db.query(`SELECT pushed_at IS NULL AS due, remote_id FROM captures_all WHERE id = $1`, [CAPTURE])
    ).rows[0];
    expect(row).toEqual({ due: true, remote_id: null });
    // Species marks go in requests the server's cap allows, and every one is sent.
    expect(markBatches.length).toBeGreaterThan(1);
    expect(Math.max(...markBatches)).toBeLessThanOrEqual(5000);
    const due = await db.query(
      `SELECT count(*)::int AS n FROM user_species us JOIN species s ON s.id = us.species_id
       WHERE s.scientific_name LIKE 'Zzpushchunk %' AND us.pushed_at IS NULL`,
    );
    expect(due.rows[0].n).toBe(0);
  });

  it("holds a photo outside Wildlife back from a server before protocol 4, still due and not failed", async () => {
    const { pushJob } = await import("./push.js");
    expect(pushed).not.toContain(GENERAL);
    expect(pushJob.status.error).toMatch(/^1 photo couldn't/);
    const row = (await db.query(`SELECT pushed_at IS NULL AS due FROM captures_all WHERE id = $1`, [GENERAL])).rows[0];
    expect(row).toEqual({ due: true });
  });

  it("sends the held-back photo once the server says protocol 4, and Lifer never syncs modes", async () => {
    syncProtocol = 4;
    const { pushJob, startPush } = await import("./push.js");
    expect(startPush()).toBe(true);
    await vi.waitFor(() => expect(pushJob.status.running).toBe(false), { timeout: 20_000, interval: 50 });
    expect(pushed).toContain(GENERAL);
    // The wildlife photo with no file still fails; the General one uploads as General, with no species.
    expect(pushJob.status.error).toMatch(/^1 photo couldn't/);
    expect(imports).toHaveLength(1);
    expect(imports[0]).toMatch(/name="domain"\r\n\r\ngeneral\r\n/);
    expect(imports[0]).not.toContain('name="speciesId"');
    const row = (await db.query(`SELECT remote_id FROM captures_all WHERE id = $1`, [GENERAL])).rows[0];
    expect(row).toEqual({ remote_id: GENERAL_ON_SERVER });
    // Its metadata follows under the server's id.
    expect(pushed).toContain(GENERAL_ON_SERVER);
    expect(urls.filter((u) => u.startsWith("/api/sync/modes"))).toEqual([]);
  });
});
