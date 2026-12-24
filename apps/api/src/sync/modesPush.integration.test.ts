// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database. Beaver's push
// against a stand-in server: the newest choice of modes wins on both sides before any photo goes,
// and a server too old to take modes gets no modes call and no photo outside Wildlife.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.APP_DATA_DIR = `${process.env.TMPDIR ?? "/tmp"}/lifer-modes-push-${process.pid}`;
  process.env.LIFER_APP_BUILD = "beaver";
});

const url = process.env.TEST_DATABASE_URL;
const FIRST = "eeeeeeee-0000-4000-8000-000000000871";
const SECOND = "eeeeeeee-0000-4000-8000-000000000872";
const ON_SERVER = "eeeeeeee-0000-4000-8000-000000000873";
const INSTANCE = "modes-push-test";
// Cleared so this install takes the stand-in as its server without asking.
const KEYS = ["sync_instance", "sync_pending_instance"];

describe.skipIf(!url)("Beaver's push syncs modes", () => {
  let db: pg.Pool;
  let server: Server;
  const dir = process.env.APP_DATA_DIR!;
  const imports: string[] = [];
  const modeCalls: string[] = [];
  let userId = "";
  let before: { modes: string[]; modes_changed_at: Date | null } | undefined;
  let syncProtocol = 3;
  /** The server account's modes; a newer stamp wins, as /sync/modes does. */
  let serverModes: { modes: string[]; changedAt: string | null } = { modes: ["wildlife"], changedAt: null };

  async function addGeneral(id: string) {
    const file = path.join(dir, `${id}.jpg`);
    writeFileSync(file, "not really a jpeg");
    await db.query(`INSERT INTO captures_all (id, user_id, domain, fingerprint) VALUES ($1, $2, 'general', $3)`, [
      id,
      userId,
      `modes-push-${id}`,
    ]);
    await db.query(
      `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, content_hash, file_size)
       VALUES ($1, 'jpeg', 'path', $2, true, $3, 17)`,
      [id, file, `modes-push-${id}`],
    );
  }
  async function push() {
    const { pushJob, startPush } = await import("./push.js");
    expect(startPush()).toBe(true);
    await vi.waitFor(() => expect(pushJob.status.running).toBe(false), { timeout: 20_000, interval: 50 });
  }
  const local = async () =>
    (await db.query(`SELECT modes, modes_changed_at FROM users WHERE id = $1`, [userId])).rows[0];

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    mkdirSync(dir, { recursive: true });
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/health") return res.end(JSON.stringify({ instanceId: INSTANCE, syncProtocol }));
        if (req.url === "/api/sync/modes" && req.method === "PUT") {
          modeCalls.push(body);
          const sent = JSON.parse(body) as typeof serverModes;
          const stamp = (s: string | null) => (s ? Date.parse(s) : -Infinity);
          if (sent.changedAt && stamp(sent.changedAt) > stamp(serverModes.changedAt)) serverModes = sent;
          return res.end(JSON.stringify(serverModes));
        }
        if (req.url === "/api/sync/push") {
          const { captures } = JSON.parse(body) as { captures: { id: string }[] };
          return res.end(
            JSON.stringify({
              outcomes: captures.map((c) => ({ id: c.id, status: "needs-file" })),
              speciesIds: {},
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
          return res.end(JSON.stringify({ captureId: ON_SERVER }));
        }
        res.statusCode = 500;
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    writeFileSync(
      path.join(dir, "server-link.json"),
      JSON.stringify({ instanceId: INSTANCE, token: "t", urls: [`http://127.0.0.1:${port}`] }),
    );
    const { getOrCreateLocalUser } = await import("../auth/session.js");
    userId = (await getOrCreateLocalUser()).id;
    before = await local();
    await db.query(`DELETE FROM install_settings WHERE key = ANY($1)`, [KEYS]);
    await db.query(`UPDATE users SET modes = '{general}', modes_changed_at = '2026-12-01T10:00:00Z' WHERE id = $1`, [
      userId,
    ]);
    const { forgetModes } = await import("../lib/modes.js");
    forgetModes();
    await addGeneral(FIRST);
  });

  afterAll(async () => {
    server?.close();
    if (db) {
      await db.query(`DELETE FROM originals WHERE capture_id = ANY($1)`, [[FIRST, SECOND]]);
      await db.query(`DELETE FROM captures_all WHERE id = ANY($1)`, [[FIRST, SECOND]]);
      await db.query(`DELETE FROM sync_tombstones WHERE ref = ANY($1)`, [[FIRST, SECOND]]);
      await db.query(`DELETE FROM install_settings WHERE key = ANY($1)`, [KEYS]);
      if (before)
        await db.query(`UPDATE users SET modes = $2, modes_changed_at = $3 WHERE id = $1`, [
          userId,
          before.modes,
          before.modes_changed_at,
        ]);
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("sends a protocol 3 server no modes call and no General photo, and counts it as held", async () => {
    await push();
    expect(modeCalls).toEqual([]);
    expect(imports).toEqual([]);
    const { heldForModes } = await import("./push.js");
    expect(heldForModes).toBeGreaterThanOrEqual(1);
    expect((await db.query(`SELECT pushed_at FROM captures_all WHERE id = $1`, [FIRST])).rows[0].pushed_at).toBeNull();
  });

  it("gives a server that never chose the desktop's modes, then uploads the General photo", async () => {
    syncProtocol = 4;
    await push();
    expect(JSON.parse(modeCalls[0])).toEqual({ modes: ["general"], changedAt: "2026-12-01T10:00:00.000000Z" });
    expect(serverModes.modes).toEqual(["general"]);
    expect(imports.some((form) => /name="domain"\r\n\r\ngeneral\r\n/.test(form))).toBe(true);
    const { heldForModes } = await import("./push.js");
    expect(heldForModes).toBe(0);
  });

  it("takes a newer choice from the server, and a General photo still goes after General is off there", async () => {
    // Changed on the server since: General off there, and a mode this side doesn't know.
    serverModes = { modes: ["vehicles", "boats"], changedAt: "2026-12-05T10:00:00.000000Z" };
    await addGeneral(SECOND);
    const sent = imports.length;
    await push();
    expect(await local()).toEqual({ modes: ["vehicles"], modes_changed_at: new Date("2026-12-05T10:00:00Z") });
    expect(serverModes.modes).toEqual(["vehicles", "boats"]);
    expect(imports.length).toBeGreaterThan(sent);
  });
});
