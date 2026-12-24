// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Versions link within one mode: General photos group by evidence, never with a Wildlife photo.
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import sharp from "sharp";
import { ExifTool } from "exiftool-vendored";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000002071";
const SPECIES = "eeeeeeee-0000-4000-8000-00000000207a";
const TOKEN = "lifer_test_version_modes_2071";

describe.skipIf(!url)("photo versions across modes", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;
  let cookieName: string;
  let exiftool: ExifTool;
  let runPass: () => Promise<{ linked: number; suggested: number }>;
  let fingerprintOf: (file: string) => Promise<{ strict: string | null; loose: string | null }>;
  const ids: Record<string, string> = {};

  const call = (route: string) => app.inject({ method: "GET", url: route, cookies: { [cookieName]: TOKEN } });

  type Tags = Record<string, string>;
  const press = (time: string): Tags => ({
    DateTimeOriginal: time,
    SubSecTimeOriginal: "17",
    SerialNumber: "054321",
    Model: "Canon EOS R5",
  });

  async function importFile(key: string, rel: string, tags: Tags, kind: "jpeg" | "raw", mode: "wildlife" | "general") {
    const file = path.join(dir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    const jpeg = `${file}.tmp.jpg`;
    await sharp({ create: { width: 80, height: 50, channels: 3, background: "#777" } })
      .jpeg()
      .toFile(jpeg);
    await exiftool.write(jpeg, tags as never, { writeArgs: ["-overwrite_original"] });
    renameSync(jpeg, file);
    const fp = await fingerprintOf(file);
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, species_id, domain, fingerprint, exif_fingerprint, taken_at)
       VALUES ($1, $2, $3, $4, $5, '2024-05-01T07:12:33Z') RETURNING id`,
      [USER, mode === "wildlife" ? SPECIES : null, mode, `version-modes-${key}`, fp.strict],
    );
    const p = await db.query<{ id: string }>(
      `INSERT INTO photos (capture_id, display_path, thumb_path, width, height)
       VALUES ($1, '/nowhere/d.webp', '/nowhere/t.webp', 80, 50) RETURNING id`,
      [c.rows[0].id],
    );
    await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [p.rows[0].id, c.rows[0].id]);
    await db.query(
      `INSERT INTO originals (user_id, capture_id, kind, ref_type, ref, managed, content_hash, file_size)
       VALUES ($1, $2, $3, 'path', $4, false, $5, 1000)`,
      [USER, c.rows[0].id, kind, file, `version-modes-hash-${key}`],
    );
    ids[key] = c.rows[0].id;
  }

  const stateOf = async (key: string) =>
    (
      await db.query<{ group_capture_id: string; evidence: string; state: string }>(
        `SELECT group_capture_id, evidence, state FROM capture_versions WHERE capture_id = $1`,
        [ids[key]],
      )
    ).rows[0] ?? null;

  async function cleanup() {
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`UPDATE captures_all SET current_photo_id = NULL WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "lifer-version-modes-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dir;
    process.env.APP_DATA_DIR = path.join(dir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    exiftool = new ExifTool();
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    const { captureRoutes } = await import("../captures/routes.js");
    ({ runVersionGroupingPass: runPass } = await import("./versionGrouping.js"));
    ({ computeExifFingerprint: fingerprintOf } = await import("./exif.js"));

    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'version-modes@test', 'x', '{wildlife,general}')`,
      [USER],
    );
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 922071, 'Vulpes modus', 'Mode Fox', 'mammalia')`,
      [SPECIES],
    );
    await db.query(`INSERT INTO user_species (user_id, species_id, state) VALUES ($1, $2, 'collected')`, [
      USER,
      SPECIES,
    ]);

    // A General RAW and its Lightroom export under another name, sharing one document.
    const street = {
      ...press("2024:05:01 07:12:33"),
      "XMP-xmpMM:OriginalDocumentID": "1111AAAA2222BBBB3333CCCC4444DDDD",
    };
    await importFile("streetRaw", "Street/IMG_7.CR3", street, "raw", "general");
    await importFile(
      "streetExport",
      "Exports/Corner.jpg",
      { ...street, "XMP-xmpMM:DocumentID": "xmp.did:s1" },
      "jpeg",
      "general",
    );
    // One press filed as General and as Wildlife: offered for review, never linked.
    const park = press("2024:05:01 07:13:10");
    await importFile("parkRaw", "Park/IMG_8.CR3", park, "raw", "general");
    await importFile("parkCopy", "Park/IMG_8-2.jpg", park, "jpeg", "wildlife");

    app = Fastify();
    await app.register(cookie);
    await app.register(captureRoutes, { prefix: "/api" });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await cleanup();
    await db.end();
    await exiftool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("links a General RAW and its export by document id", async () => {
    await runPass();
    expect(await stateOf("streetExport")).toMatchObject({
      group_capture_id: ids.streetRaw,
      evidence: "document_id",
      state: "linked",
    });
  });

  it("offers a General and a Wildlife file of one press for review, never linking them", async () => {
    const states = [await stateOf("parkRaw"), await stateOf("parkCopy")].map((s) => s?.state ?? null);
    expect(states).not.toContain("linked");
    expect(states).toContain("suggested");
  });

  it("lists only same-mode photos in the link picker", async () => {
    const group = (await call(`/api/captures/${ids.parkRaw}/versions`)).json();
    const nearby = group.nearby.map((n: { captureId: string }) => n.captureId);
    expect(nearby).toContain(ids.streetRaw);
    expect(nearby).not.toContain(ids.parkCopy);
    const byName = (await call(`/api/captures/${ids.parkRaw}/versions/candidates?q=IMG_8`)).json();
    expect(byName.items).toEqual([]);
    const wildlife = (await call(`/api/captures/${ids.parkCopy}/versions/candidates?q=IMG_`)).json();
    expect(wildlife.items.map((i: { captureId: string }) => i.captureId)).toEqual([]);
  });
});
