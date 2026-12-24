// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database. The mirror pull end
// to end against a stand-in server whose change feed is the real one, for another user in the same
// database: a reader before protocol 3 keeps its copy of a photo that leaves Wildlife, and once both
// sides are on 3 the pull catches up on what the older feed held back.
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CaptureChange } from "./changes.js";

vi.hoisted(() => {
  process.env.APP_DATA_DIR = `${process.env.TMPDIR ?? "/tmp"}/lifer-mirror-run-${process.pid}`;
});

const url = process.env.TEST_DATABASE_URL;
const SERVER_USER = "eeeeeeee-0000-4000-8000-000000000871";
const SPECIES = "eeeeeeee-0000-4000-8000-00000000087a";
// pushRun's instance: that file may run alongside, and the install keeps one linked server.
const INSTANCE = "push-run-test";
const KEYS = ["mirror_cursor", "sync_instance", "sync_pending_instance"];

describe.skipIf(!url)("mirror pull", () => {
  let db: pg.Pool;
  let server: Server;
  let protocol: number | undefined;
  const dir = process.env.APP_DATA_DIR!;
  // Both sides share one database, so the desktop gets the server's rows under fresh ids.
  const ids = new Map<string, string>();
  const local = (id: string) => ids.get(id) ?? (ids.set(id, randomUUID()), ids.get(id)!);
  const serverRows: Record<string, string> = {};
  // Photos (desktop ids) the server has no file for, and how many catch-up pages were asked for.
  const noFile = new Set<string>();
  let catchUps = 0;

  const capture = async (domain: string, fingerprint: string) => {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, domain, species_id, fingerprint) VALUES ($1, $2, $3, $4) RETURNING id`,
      [SERVER_USER, domain, domain === "wildlife" ? SPECIES : null, fingerprint],
    );
    const p = await db.query<{ id: string }>(
      `INSERT INTO photos (capture_id, display_path, thumb_path, width, height) VALUES ($1, '/nowhere/d.webp', '/nowhere/t.webp', 30, 20) RETURNING id`,
      [c.rows[0].id],
    );
    await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [p.rows[0].id, c.rows[0].id]);
    return c.rows[0].id;
  };
  const desktopRow = async (serverId: string) =>
    (
      await db.query(
        `SELECT domain, species_id IS NULL AS no_species, deleted_at IS NOT NULL AS trashed FROM captures_all WHERE id = $1`,
        [local(serverId)],
      )
    ).rows[0] ?? null;
  const pull = async () => {
    const { mirrorJob, startMirrorPull } = await import("./mirror.js");
    expect(startMirrorPull()).toBe(true);
    await vi.waitFor(() => expect(mirrorJob.status.running).toBe(false), { timeout: 20_000, interval: 50 });
    expect(mirrorJob.status.error ?? null).toBeNull();
  };

  async function cleanup() {
    await db.query(`DELETE FROM captures_all WHERE user_id = $1 OR id = ANY($2::uuid[])`, [
      SERVER_USER,
      [...ids.values()],
    ]);
    await db.query(`DELETE FROM sync_tombstones WHERE user_id = $1`, [SERVER_USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [SERVER_USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    await db.query(`DELETE FROM install_settings WHERE key = ANY($1)`, [KEYS]);
  }

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    mkdirSync(dir, { recursive: true });
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'mirror-run@test', 'x')`, [SERVER_USER]);
    await db.query(
      `INSERT INTO species (id, scientific_name, common_name, taxon_class, gbif_key) VALUES ($1, 'Zzmirrorrun testus', 'Run Bird', 'aves', 980871)`,
      [SPECIES],
    );
    const { listChanges } = await import("./changes.js");
    server = createServer((req, res) => {
      const u = new URL(req.url!, "http://x");
      res.setHeader("content-type", "application/json");
      if (u.pathname === "/health")
        return res.end(JSON.stringify({ instanceId: INSTANCE, ...(protocol && { syncProtocol: protocol }) }));
      if (u.pathname.startsWith("/api/photos/")) {
        if (noFile.has(u.pathname.split("/")[3])) res.statusCode = 404;
        return res.end("webp-bytes");
      }
      if (u.pathname === "/api/sync/user-species") return res.end(JSON.stringify({ items: [] }));
      if (u.pathname === "/api/sync/changes") {
        const q = u.searchParams;
        if (q.get("outsideWildlife") === "true") catchUps++;
        void listChanges(
          db,
          SERVER_USER,
          { since: q.get("since")!, after: q.get("after")! },
          Number(q.get("limit")),
          Number(q.get("protocol") ?? 2),
          q.get("outsideWildlife") === "true",
        ).then((page) =>
          res.end(
            JSON.stringify({
              ...page,
              items: page.items.map((i: CaptureChange) => ({
                ...i,
                id: local(i.id),
                photo: i.photo && { ...i.photo, id: local(i.photo.id) },
              })),
              purged: page.purged.map((p) => ({ ...p, id: local(p.id) })),
            }),
          ),
        );
        return;
      }
      // Albums, trips and the rest: nothing.
      res.end(JSON.stringify({ items: [], purged: [], last: null, next: null }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    writeFileSync(
      path.join(dir, "server-link.json"),
      JSON.stringify({ instanceId: INSTANCE, token: "t", urls: [`http://127.0.0.1:${port}`] }),
    );
    serverRows.general = await capture("general", "mirror-run-general");
    serverRows.wildlife = await capture("wildlife", "mirror-run-wildlife");
    serverRows.leaving = await capture("wildlife", "mirror-run-leaving");
  });

  afterAll(async () => {
    server?.close();
    if (db) {
      await cleanup();
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  const wild = { domain: "wildlife", no_species: false, trashed: false };
  const general = { domain: "general", no_species: true, trashed: false };

  it("before protocol 3 takes wildlife only, and keeps its copy of a photo that leaves Wildlife", async () => {
    protocol = undefined;
    await pull();
    expect(await desktopRow(serverRows.wildlife)).toEqual(wild);
    expect(await desktopRow(serverRows.leaving)).toEqual(wild);
    expect(await desktopRow(serverRows.general)).toBeNull();

    await db.query(`UPDATE captures_all SET domain = 'general', species_id = NULL WHERE id = $1`, [serverRows.leaving]);
    await pull();
    expect(await desktopRow(serverRows.leaving)).toEqual(wild);
    expect(await desktopRow(serverRows.wildlife)).toEqual(wild);
    const cursor = await db.query(`SELECT value FROM install_settings WHERE key = 'mirror_cursor'`);
    expect(cursor.rows[0].value.protocol).toBe(2);
  });

  it("once the server is on protocol 3, catches up on what the older feed held back, once", async () => {
    protocol = 3;
    await pull();
    expect(await desktopRow(serverRows.general)).toEqual(general);
    // The stale wildlife copy is updated in place, not copied.
    expect(await desktopRow(serverRows.leaving)).toEqual(general);
    const copies = await db.query(`SELECT 1 FROM captures_all WHERE fingerprint = 'mirror-run-leaving'`);
    expect(copies.rowCount).toBe(2);
    const cursor = await db.query(`SELECT value FROM install_settings WHERE key = 'mirror_cursor'`);
    expect(cursor.rows[0].value.protocol).toBe(3);
  });

  it("stops repeating the catch-up for a photo the server never has a file for", async () => {
    const id = await capture("general", "mirror-run-nofile");
    const photo = await db.query<{ id: string }>(`SELECT current_photo_id AS id FROM captures_all WHERE id = $1`, [id]);
    noFile.add(local(photo.rows[0].id));
    await db.query(
      `UPDATE install_settings SET value = jsonb_set(value, '{protocol}', '2') WHERE key = 'mirror_cursor'`,
    );
    const earned = async () =>
      (await db.query(`SELECT value FROM install_settings WHERE key = 'mirror_cursor'`)).rows[0].value.protocol;
    for (let i = 0; i < 6 && (await earned()) !== 3; i++) await pull();
    expect(await earned()).toBe(3);
    const before = catchUps;
    await pull();
    expect(catchUps).toBe(before);
  });

  it("holds the cursor for a photo missing its file even behind one that is out of tries", async () => {
    const fileOf = async (serverId: string) =>
      (await db.query<{ id: string }>(`SELECT current_photo_id AS id FROM captures_all WHERE id = $1`, [serverId]))
        .rows[0].id;
    const hasPhoto = async (serverId: string) =>
      (await db.query(`SELECT 1 FROM captures_all WHERE id = $1 AND current_photo_id IS NOT NULL`, [local(serverId)]))
        .rowCount;
    const a = await capture("wildlife", "mirror-run-never");
    noFile.add(local(await fileOf(a)));
    // Uses up A's tries; the fourth pull comes with B on the same page.
    for (let i = 0; i < 3; i++) await pull();
    const b = await capture("wildlife", "mirror-run-late");
    noFile.add(local(await fileOf(b)));
    await pull();
    expect(await hasPhoto(b)).toBe(0);
    noFile.delete(local(await fileOf(b)));
    await pull();
    expect(await hasPhoto(b)).toBe(1);
    expect(await hasPhoto(a)).toBe(0);
  });
});
