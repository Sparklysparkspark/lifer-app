// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Facet tags from connected apps: each app replaces only its own, the user's edits win, and only
// confirmed tags reach the photo's tags and its file.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "27027000-0000-4000-8000-000000000001";
const OTHER = "27027000-0000-4000-8000-000000000002";
const APP_KEY = "lifer_test_tags_app_270";
const OTHER_APP_KEY = "lifer_test_tags_other_app_270";
const HAND_KEY = "lifer_test_tags_hand_270";
const OTHERS_KEY = "lifer_test_tags_second_account_270";

type Tag = { facet: string; value: string; state: string; region?: object };
const team = (value: string, state = "confirmed"): Tag => ({ facet: "Team", value, state });

describe.skipIf(!url)("facet tags from connected apps", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let shade = 0;

  async function upload(fields: Record<string, string>, key = APP_KEY) {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    const bytes = await sharp({
      create: { width: 32, height: 24, channels: 3, background: { r: ++shade, g: 80, b: 40 } },
    })
      .jpeg()
      .toBuffer();
    form.append("file", new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }), `IMG_${shade}.jpg`);
    const res = new Response(form);
    return app.inject({
      method: "POST",
      url: "/api/uploads",
      headers: { "x-api-key": key, "content-type": res.headers.get("content-type")! },
      payload: Buffer.from(await res.arrayBuffer()),
    });
  }
  async function newPhoto(key = APP_KEY): Promise<string> {
    const res = await upload({ domain: "sports" }, key);
    expect(res.statusCode, res.body).toBe(201);
    return res.json().captureId;
  }
  const send = (photos: object[], key = APP_KEY) =>
    app.inject({ method: "POST", url: "/api/imports/v1/tags", payload: { photos }, headers: { "x-api-key": key } });
  const tagsOf = async (id: string) =>
    (await db.query<{ tags: string[] }>(`SELECT tags FROM captures_all WHERE id = $1`, [id])).rows[0].tags;
  const rowsOf = async (id: string) =>
    (
      await db.query(
        `SELECT tag, source, state, region FROM capture_tag_sources WHERE capture_id = $1 ORDER BY source, tag`,
        [id],
      )
    ).rows;

  async function cleanup() {
    await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM originals WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM captures_all WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM api_keys WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [[USER, OTHER]]);
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-tag-sources-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES
         ($1, 'tags270@test', 'x', '{general,sports}'), ($2, 'tags270b@test', 'x', '{general,sports}')`,
      [USER, OTHER],
    );
    const { hashApiKey } = await import("../auth/apiKeys.js");
    const scopes = ["imports.write", "photos.write"];
    for (const [user, token, plugin] of [
      [USER, APP_KEY, "com.example.cull"],
      [USER, OTHER_APP_KEY, "com.example.other"],
      [USER, HAND_KEY, null],
      [OTHER, OTHERS_KEY, "com.example.cull"],
    ])
      await db.query(
        `INSERT INTO api_keys (user_id, name, key_hash, permissions, plugin_id) VALUES ($1, 'k', $2, $3, $4)`,
        [user, hashApiKey(token!), scopes, plugin],
      );
    const { uploadRoutes } = await import("../uploads/routes.js");
    const { tagsRoutes } = await import("./tagsRoutes.js");
    const { captureTagRoutes } = await import("../captures/tags.js");
    app = Fastify();
    await app.register(cookie);
    await app.register(multipart, { limits: { fileSize: 50 * 1024 * 1024 } });
    await app.register(uploadRoutes, { prefix: "/api" });
    await app.register(tagsRoutes, { prefix: "/api" });
    await app.register(captureTagRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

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
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("adds a confirmed tag to the photo and its file, and a suggestion to neither", async () => {
    const id = await newPhoto();
    const res = await send([
      {
        captureId: id,
        tags: [
          {
            facet: "Team",
            value: "  Riverside Lions ",
            state: "confirmed",
            region: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
          },
          { facet: "Player", value: "Sam Lee", state: "suggested" },
        ],
      },
    ]);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().results).toEqual([
      {
        path: null,
        captureId: id,
        status: "applied",
        tags: [
          { facet: "Team", value: "Riverside Lions", state: "confirmed", result: "added" },
          { facet: "Player", value: "Sam Lee", state: "suggested", result: "added" },
        ],
      },
    ]);
    expect(await tagsOf(id)).toEqual(["Team|Riverside Lions"]);
    const rows = await rowsOf(id);
    expect(rows.map((r) => [r.tag, r.source, r.state])).toEqual([
      ["Player|Sam Lee", "app:com.example.cull", "suggested"],
      ["Team|Riverside Lions", "app:com.example.cull", "confirmed"],
    ]);
    expect(rows[1].region.map((n: number) => Math.round(n * 10) / 10)).toEqual([0.1, 0.2, 0.3, 0.4]);

    const { pool } = await import("@lifer/core/db.js");
    const ref = (await pool.query(`SELECT ref FROM originals WHERE capture_id = $1 AND kind = 'jpeg'`, [id])).rows[0]
      .ref as string;
    const { readExifTags } = await import("../uploads/exif.js");
    const keywords = JSON.stringify((await readExifTags(ref)) as unknown);
    expect(keywords).toContain("Riverside Lions");
    expect(keywords).not.toContain("Sam Lee");
  }, 60_000);

  it("replaces only the same app's tags; another app's and the user's own copy stay", async () => {
    const id = await newPhoto();
    await app.inject({
      method: "PATCH",
      url: `/api/captures/${id}/tags`,
      payload: { tags: ["Team|Tigers"] },
      headers: { "x-api-key": APP_KEY },
    });
    await send([{ captureId: id, tags: [team("Lions"), team("Tigers"), team("Bears")] }]);
    await send([{ captureId: id, tags: [team("Lions"), team("Owls")] }], OTHER_APP_KEY);
    // The re-send drops Tigers and Bears from this app; Tigers is the user's, Lions also the other app's.
    const again = await send([{ captureId: id, tags: [team("Wolves")] }]);
    expect(again.json().results[0].tags).toEqual([
      { facet: "Team", value: "Wolves", state: "confirmed", result: "added" },
    ]);
    expect([...(await tagsOf(id))].sort()).toEqual(["Team|Lions", "Team|Owls", "Team|Tigers", "Team|Wolves"]);
    expect((await rowsOf(id)).map((r) => [r.tag, r.source])).toEqual([
      ["Team|Wolves", "app:com.example.cull"],
      ["Team|Lions", "app:com.example.other"],
      ["Team|Owls", "app:com.example.other"],
      // The user's own copy is never the app's: no app row, so no app can take it off.
      ["Team|Tigers", "user"],
    ]);

    // A hand-made key is its own source: it can't clear the paired app's tags.
    await send([{ captureId: id, tags: [] }], HAND_KEY);
    expect(await tagsOf(id)).toContain("Team|Wolves");
    // An empty list clears the app's own.
    await send([{ captureId: id, tags: [] }]);
    expect(await tagsOf(id)).not.toContain("Team|Wolves");
    expect((await rowsOf(id)).filter((r) => r.source === "app:com.example.cull")).toEqual([]);
  }, 60_000);

  it("keeps a tag the user removed out, and gives the user only the tags they added", async () => {
    const id = await newPhoto();
    await send([{ captureId: id, tags: [team("Lions"), team("Owls"), team("Bears", "suggested")] }]);
    const save = (tags: string[]) =>
      app.inject({
        method: "PATCH",
        url: `/api/captures/${id}/tags`,
        payload: { tags },
        headers: { "x-api-key": APP_KEY },
      });
    // Owls removed; Lions left as it was; a plain tag and a player added.
    const edit = await save(["Team|Lions", "flight", "Player|Sam Doe"]);
    expect(edit.statusCode, edit.body).toBe(200);
    expect((await rowsOf(id)).map((r) => [r.tag, r.source, r.state])).toEqual([
      ["Team|Bears", "app:com.example.cull", "suggested"],
      ["Team|Lions", "app:com.example.cull", "confirmed"],
      ["Team|Owls", "app:com.example.cull", "rejected"],
      ["Player|Sam Doe", "user", "confirmed"],
      ["Team|Owls", "user", "rejected"],
    ]);
    const res = await send([{ captureId: id, tags: [team("Lions"), team("Owls"), team("Bears", "suggested")] }]);
    expect(res.json().results[0].tags.map((t: { result: string }) => t.result)).toEqual([
      "already",
      "rejected",
      "already",
    ]);
    // Lions is still the app's, so its empty send clears it; the user's player and plain tag stay.
    await send([{ captureId: id, tags: [] }]);
    expect(await tagsOf(id)).toEqual(["flight", "Player|Sam Doe"]);
  }, 60_000);

  it("lets an app adopt a facet tag read from a file, never one the user removed", async () => {
    const id = await newPhoto();
    // As an import leaves a tag it read from the file: in the list, with no source row.
    await db.query(`UPDATE captures_all SET tags = '{Team|Lions,Team|Owls}' WHERE id = $1`, [id]);
    const adopted = await send([{ captureId: id, tags: [team("Lions")] }]);
    expect(adopted.json().results[0].tags[0].result).toBe("already");
    expect((await rowsOf(id)).map((r) => [r.tag, r.source])).toEqual([["Team|Lions", "app:com.example.cull"]]);
    await send([{ captureId: id, tags: [] }]);
    expect(await tagsOf(id)).toEqual(["Team|Owls"]);

    await app.inject({
      method: "PATCH",
      url: `/api/captures/${id}/tags`,
      payload: { tags: [] },
      headers: { "x-api-key": APP_KEY },
    });
    const again = await send([{ captureId: id, tags: [team("Owls")] }]);
    expect(again.json().results[0].tags[0].result).toBe("rejected");
    expect(await tagsOf(id)).toEqual([]);
  }, 60_000);

  it("refuses bad tags, and tags without an app's key", async () => {
    const id = await newPhoto();
    const bad = async (tags: object[]) => (await send([{ captureId: id, tags }])).statusCode;
    expect(await bad([{ facet: "Coach", value: "Pat", state: "confirmed" }])).toBe(400);
    expect(await bad([team("Lions|Tigers")])).toBe(400);
    expect(await bad([team("   ")])).toBe(400);
    expect(await bad([team("a".repeat(201))])).toBe(400);
    expect(await bad([{ ...team("Lions"), region: { x: 0.8, y: 0, w: 0.3, h: 0.1 } }])).toBe(400);
    expect(await bad(Array.from({ length: 201 }, (_, i) => team(`T${i}`)))).toBe(400);
    expect(await bad(Array.from({ length: 200 }, (_, i) => team(`T${i}`)))).toBe(200);
    const badUpload = await upload({ domain: "sports", tags: JSON.stringify([team("A|B")]) });
    expect(badUpload.statusCode).toBe(400);
  }, 60_000);

  it("never reaches another account's photos", async () => {
    const theirs = await newPhoto(OTHERS_KEY);
    await send([{ captureId: theirs, tags: [team("Lions")] }], OTHERS_KEY);
    const res = await send([{ captureId: theirs, tags: [team("Hawks")] }]);
    expect(res.json().results).toEqual([{ path: null, captureId: null, status: "not_in_lifer", tags: [] }]);
    expect(await tagsOf(theirs)).toEqual(["Team|Lions"]);
    expect((await rowsOf(theirs)).length).toBe(1);
  }, 60_000);

  it("matches a photo by path and gives an upload's tags the same rows as the JSON route", async () => {
    const tags = [team("Lions"), { facet: "Number", value: "23", state: "suggested" }];
    const up = await upload({ domain: "sports", tags: JSON.stringify(tags) });
    expect(up.statusCode, up.body).toBe(201);
    const uploaded = up.json().captureId as string;
    const viaJson = await newPhoto();
    await send([{ captureId: viaJson, tags }]);
    const strip = (rows: { tag: string; source: string; state: string }[]) =>
      rows.map(({ tag, source, state }) => [tag, source, state]);
    expect(strip(await rowsOf(uploaded))).toEqual(strip(await rowsOf(viaJson)));
    expect(await tagsOf(uploaded)).toEqual(["Team|Lions"]);

    const { pool } = await import("@lifer/core/db.js");
    const ref = (await pool.query(`SELECT ref FROM originals WHERE capture_id = $1`, [uploaded])).rows[0].ref as string;
    const byPath = await send([{ path: ref, tags: [team("Owls")] }]);
    expect(byPath.json().results[0]).toMatchObject({ captureId: uploaded, status: "applied" });
    expect(await tagsOf(uploaded)).toEqual(["Team|Owls"]);
    const missing = await send([{ path: "/Volumes/Archive A/none.jpg", tags: [team("Owls")] }]);
    expect(missing.json().results[0]).toMatchObject({ captureId: null, status: "not_in_lifer" });
  }, 60_000);

  it("keeps one app-owned tag when the file carries the same facet keyword, and the app can still clear it", async () => {
    const id = await newPhoto();
    await send([{ captureId: id, tags: [team("Lions")] }]);
    const { pool } = await import("@lifer/core/db.js");
    const ref = (await pool.query(`SELECT ref FROM originals WHERE capture_id = $1 AND kind = 'jpeg'`, [id])).rows[0]
      .ref as string;
    const { exiftool } = await import("exiftool-vendored");
    const { extractLiferTags, readExifTags } = await import("../uploads/exif.js");
    // Preen writes the same tag into the file in its shape: the value flat, the tag as a top-level hierarchy.
    await exiftool.write(
      ref,
      { "XMP-dc:Subject+": ["Lions"], "XMP-lr:HierarchicalSubject+": ["Team|Lions"] } as never,
      { writeArgs: ["-overwrite_original"] },
    );
    const read = async () => (await readExifTags(ref)) as unknown as Record<string, unknown>;
    expect(extractLiferTags(await read())).toEqual(["Team|Lions"]);
    expect(await tagsOf(id)).toEqual(["Team|Lions"]);
    expect((await rowsOf(id)).map((r) => [r.tag, r.source])).toEqual([["Team|Lions", "app:com.example.cull"]]);

    await send([{ captureId: id, tags: [] }]);
    expect(await tagsOf(id)).toEqual([]);
    expect(await rowsOf(id)).toEqual([]);
    const file = await read();
    expect(file.HierarchicalSubject ?? []).not.toContain("Team|Lions");
    expect(file.Subject ?? []).not.toContain("Lions");
  }, 60_000);

  it("moves the photo's updated_at when only a suggestion changes", async () => {
    const id = await newPhoto();
    await db.query(`UPDATE captures_all SET updated_at = now() - interval '1 day' WHERE id = $1`, [id]);
    const before = (await db.query(`SELECT updated_at FROM captures_all WHERE id = $1`, [id])).rows[0].updated_at;
    await send([{ captureId: id, tags: [team("Lions", "suggested")] }]);
    const after = (await db.query(`SELECT updated_at FROM captures_all WHERE id = $1`, [id])).rows[0].updated_at;
    expect(after.getTime()).toBeGreaterThan(before.getTime());
  }, 60_000);
});
