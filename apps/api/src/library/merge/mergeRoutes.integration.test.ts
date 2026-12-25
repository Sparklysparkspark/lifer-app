// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The shell-only routes over HTTP, and the merge review list's filters.
import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance, type InjectOptions } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const LAUNCH = "merge-routes-launch-token";
const SHELL = "merge-routes-shell-token";
const HOST = { host: "127.0.0.1:4310" };
const MERGE_ID = `merge-routes-${randomUUID()}`;

describe.skipIf(!url)("shell-only routes and the merge review", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let savedState: unknown;
  const capture = randomUUID();

  const call = (o: InjectOptions, headers: Record<string, string>) =>
    app.inject({ ...o, headers: { ...HOST, "x-lifer-client": "1", ...headers } } as InjectOptions);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.SINGLE_USER_MODE = "1";
    process.env.LIFER_LAUNCH_TOKEN = LAUNCH;
    process.env.LIFER_SHELL_TOKEN = SHELL;
    db = new pg.Pool({ connectionString: url });
    const { installSchemas } = await import("../../lib/schema.js");
    const { apiRoutes } = await import("../../apiRoutes.js");
    const { desktopRequestGate } = await import("../../auth/desktopGate.js");
    const { getOrCreateLocalUser } = await import("../../auth/session.js");
    app = Fastify();
    installSchemas(app);
    await app.register(cookie);
    app.addHook("onRequest", desktopRequestGate(4310));
    await app.register(apiRoutes, { prefix: "/api" });
    await app.ready();

    savedState = (await db.query(`SELECT value FROM install_settings WHERE key = 'library_merge'`)).rows[0]?.value;
    const user = (await getOrCreateLocalUser()).id;
    await db.query(
      `INSERT INTO captures_all (id, user_id, fingerprint, domain, taken_at) VALUES ($1, $2, $3, 'general', '2024-05-01T08:00:00Z')`,
      [capture, user, `fp-${capture}`],
    );
    const photo = (
      await db.query<{ id: string }>(
        `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, 'd.jpg', 't.jpg') RETURNING id`,
        [capture],
      )
    ).rows[0].id;
    await db.query(`UPDATE captures_all SET current_photo_id = $2 WHERE id = $1`, [capture, photo]);
    await db.query(
      `INSERT INTO originals (capture_id, user_id, kind, ref_type, ref, managed, content_hash, file_size)
       VALUES ($1, $2, 'jpeg', 'path', '/Volumes/Archive/Trip/a.jpg', false, $3, 10)`,
      [capture, user, `hash-${capture}`],
    );
    await db.query(
      `INSERT INTO install_settings (key, value) VALUES ('library_merge', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify({ mergeId: MERGE_ID, done: [], table: null, after: null, reconnect: [], finishedAt: null })],
    );
    await db.query(
      `INSERT INTO library_merge_log (merge_id, table_name, action, row_key) VALUES
         ($1, 'captures_all', 'added', $2), ($1, 'captures_all', 'matched', $2),
         ($1, 'albums', 'kept-both', '{"id":"x"}'), ($1, 'albums', 'dropped', NULL)`,
      [MERGE_ID, JSON.stringify({ id: capture })],
    );
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (!db) return;
    await db.query(`DELETE FROM library_merge_log WHERE merge_id = $1`, [MERGE_ID]);
    await db.query(`DELETE FROM captures_all WHERE id = $1`, [capture]);
    if (savedState === undefined) await db.query(`DELETE FROM install_settings WHERE key = 'library_merge'`);
    else await db.query(`UPDATE install_settings SET value = $1 WHERE key = 'library_merge'`, [savedState]);
    await db.end();
  });

  it("takes the shell's own token, never the launch token the window also has", async () => {
    const hash = "a".repeat(64);
    const routes: Array<[InjectOptions, number]> = [
      [
        {
          method: "PUT",
          url: "/api/plugins/v1/host-tickets/com.example.shell-test",
          payload: { ticketHash: hash, name: "X", scopes: [] },
        },
        200,
      ],
      [{ method: "DELETE", url: `/api/plugins/v1/host-tickets/com.example.shell-test/${hash}` }, 200],
      // Past the gate, a source on another computer is refused before anything starts.
      [
        {
          method: "POST",
          url: "/api/library/merge",
          payload: { sourceUrl: "postgres://db.example.com/x", sourceSecretsDir: "/s", sourceAppData: "/a" },
        },
        400,
      ],
      [{ method: "POST", url: "/api/uploads/picked-files", payload: { paths: [] } }, 200],
    ];
    for (const [route, passes] of routes) {
      expect((await call(route, { "x-lifer-launch-token": LAUNCH })).statusCode, route.url as string).toBe(404);
      expect(
        (await call(route, { "x-lifer-launch-token": LAUNCH, "x-lifer-shell-token": "guess" })).statusCode,
        route.url as string,
      ).toBe(404);
      expect(
        (await call(route, { "x-lifer-launch-token": LAUNCH, "x-lifer-shell-token": SHELL })).statusCode,
        route.url as string,
      ).toBe(passes);
    }
  });

  it("filters the review list by table and by several actions, with each photo row's photo", async () => {
    const list = async (query: string) => {
      const res = await call(
        { method: "GET", url: `/api/library/merge/decisions?${query}` },
        {
          "x-lifer-launch-token": LAUNCH,
        },
      );
      expect(res.statusCode).toBe(200);
      return res.json().items as Array<{ table: string; action: string; photo: Record<string, string> | null }>;
    };
    const photos = await list("table=captures_all");
    expect(photos.map((i) => i.action)).toEqual(["added", "matched"]);
    expect(photos[0].photo).toMatchObject({ file: "/Volumes/Archive/Trip/a.jpg" });
    expect(photos[0].photo!.id).toBeTruthy();
    expect(new Date(photos[0].photo!.takenAt).toISOString()).toBe("2024-05-01T08:00:00.000Z");

    const several = await list("action=added,kept-both");
    expect(several.map((i) => [i.table, i.action])).toEqual([
      ["captures_all", "added"],
      ["albums", "kept-both"],
    ]);
    expect(several[1].photo).toBeNull();
    expect((await list("table=albums&action=dropped")).map((i) => i.action)).toEqual(["dropped"]);
  });
});
