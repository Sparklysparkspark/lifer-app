// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database:
//   TEST_DATABASE_URL=postgres://lifer:lifer@localhost:5432/lifer_test npx vitest run versionGrouping
// Edits and exports of one moment become one capture, only on evidence, and every link undoes.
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
const USER = "eeeeeeee-0000-4000-8000-000000001851";
const SPECIES = "eeeeeeee-0000-4000-8000-00000000185a";
const OTHER_SPECIES = "eeeeeeee-0000-4000-8000-00000000185b";
const TOKEN = "lifer_test_versions_1851";

describe.skipIf(!url)("photo versions", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;
  let cookieName: string;
  let exiftool: ExifTool;
  let runPass: () => Promise<{ linked: number; suggested: number }>;
  let fingerprintOf: (file: string) => Promise<{ strict: string | null; loose: string | null }>;
  const ids: Record<string, string> = {};

  const call = (method: "GET" | "POST", route: string, payload?: unknown) =>
    app.inject({ method, url: route, payload: payload as object, cookies: { [cookieName]: TOKEN } });

  type Tags = Record<string, string>;
  const PRESS: Tags = {
    DateTimeOriginal: "2024:05:01 07:12:33",
    SubSecTimeOriginal: "42",
    SerialNumber: "012345",
    Model: "Canon EOS R5",
  };

  async function writeFile(rel: string, size: number, tags: Tags): Promise<string> {
    const file = path.join(dir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    // Written as a JPEG, then named as the format it stands in for: only metadata is read.
    const jpeg = `${file}.tmp.jpg`;
    await sharp({ create: { width: size, height: Math.round(size * 0.66), channels: 3, background: "#777" } })
      .jpeg()
      .toFile(jpeg);
    await exiftool.write(jpeg, tags as never, { writeArgs: ["-overwrite_original"] });
    renameSync(jpeg, file);
    return file;
  }

  /** One file imported as its own capture, as every import does before grouping. */
  async function importFile(
    key: string,
    rel: string,
    size: number,
    tags: Tags,
    kind: "jpeg" | "raw" = "jpeg",
    species = SPECIES,
  ) {
    const file = await writeFile(rel, size, tags);
    const fp = await fingerprintOf(file);
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures (user_id, species_id, fingerprint, exif_fingerprint, taken_at)
       VALUES ($1, $2, $3, $4, '2024-05-01T07:12:33Z') RETURNING id`,
      [USER, species, `versions-${key}`, fp.strict],
    );
    const p = await db.query<{ id: string }>(
      `INSERT INTO photos (capture_id, display_path, thumb_path, width, height)
       VALUES ($1, '/nowhere/d.webp', '/nowhere/t.webp', $2, $3) RETURNING id`,
      [c.rows[0].id, size, Math.round(size * 0.66)],
    );
    await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [p.rows[0].id, c.rows[0].id]);
    await db.query(
      `INSERT INTO originals (user_id, capture_id, kind, ref_type, ref, managed, content_hash, file_size)
       VALUES ($1, $2, $3, 'path', $4, false, $5, 1000)`,
      [USER, c.rows[0].id, kind, file, `versions-hash-${key}`],
    );
    ids[key] = c.rows[0].id;
  }

  const visible = async () =>
    Number((await db.query(`SELECT count(*) FROM captures WHERE user_id = $1`, [USER])).rows[0].count);
  const groupOf = async (key: string) =>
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
    await db.query(`DELETE FROM species WHERE id = ANY($1)`, [[SPECIES, OTHER_SPECIES]]);
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "lifer-versions-"));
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
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'versions@test', 'x')`, [USER]);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 921851, 'Alces testus', 'Test Moose', 'mammalia'), ($2, 921852, 'Alces alter', 'Other Moose', 'mammalia')`,
      [SPECIES, OTHER_SPECIES],
    );
    await db.query(`INSERT INTO user_species (user_id, species_id, state) VALUES ($1, $2, 'collected')`, [
      USER,
      SPECIES,
    ]);

    // Three exports of one press sharing a document, at three sizes.
    const moose = { ...PRESS, "XMP-xmpMM:OriginalDocumentID": "AAAA1111BBBB2222CCCC3333DDDD4444" };
    await importFile("moose", "Moose/_M8A6162.jpg", 120, { ...moose, "XMP-xmpMM:DocumentID": "xmp.did:01" });
    await importFile("moose2", "Moose/_M8A6162-2.jpg", 64, { ...moose, "XMP-xmpMM:DocumentID": "xmp.did:02" });
    await importFile("moose6", "Moose/_M8A6162-6.jpg", 200, { ...moose, "XMP-xmpMM:DocumentID": "xmp.did:06" });
    // Same press, its own document: never linked by the rules, only suggested.
    await importFile("other", "Moose/_M8A6162-9.jpg", 90, {
      ...PRESS,
      "XMP-xmpMM:OriginalDocumentID": "EEEE5555FFFF6666EEEE5555FFFF6666",
    });

    // A RAW, its denoised DNG and three exports.
    const fox = { ...PRESS, DateTimeOriginal: "2024:06:02 18:00:01" };
    const foxDoc = { "XMP-xmpMM:OriginalDocumentID": "9999888877776666", ...fox };
    await importFile("raw", "Fox/IMG_1.CR3", 100, fox, "raw");
    await importFile("dng", "Fox/IMG_1-Enhanced-NR.dng", 100, { ...foxDoc, "XMP-xmpMM:DocumentID": "xmp.did:d1" });
    for (const n of ["2", "3", "4"]) {
      await importFile(`fox${n}`, `Fox/IMG_1-${n}.jpg`, 80, { ...foxDoc, "XMP-xmpMM:DocumentID": `xmp.did:e${n}` });
    }

    // One press filed under two species (a misidentified copy): never linked, which would hide
    // one species behind the other.
    const heron = { ...PRESS, DateTimeOriginal: "2024:07:03 09:00:00" };
    await importFile("heronRaw", "Heron/IMG_9.CR3", 100, heron, "raw");
    await importFile("heronCopy", "Hawk/IMG_9-2.jpg", 80, heron, "jpeg", OTHER_SPECIES);

    // One stem in two folders, different presses.
    await importFile("a", "a/IMG_5.jpg", 50, { ...PRESS, DateTimeOriginal: "2023:01:01 10:00:00" });
    await importFile("b", "b/IMG_5.jpg", 50, { ...PRESS, DateTimeOriginal: "2023:02:01 10:00:00" });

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

  it("links only on evidence and counts the moment once", async () => {
    const before = await visible();
    expect(before).toBe(13);
    await runPass();

    // The camera file wins the group; the exports link on their shared document.
    const moose = await groupOf("moose2");
    expect(moose).toMatchObject({ evidence: "document_id", state: "linked" });
    expect(await groupOf("moose6")).toMatchObject({ group_capture_id: moose.group_capture_id });
    expect(await groupOf("other")).toMatchObject({ state: "suggested" });

    // The DNG links to the RAW on the press and its name; the exports follow its document.
    expect(await groupOf("dng")).toMatchObject({
      group_capture_id: ids.raw,
      evidence: "time_serial_suffix",
      state: "linked",
    });
    for (const n of ["2", "3", "4"]) expect(await groupOf(`fox${n}`)).toMatchObject({ group_capture_id: ids.raw });

    expect(await groupOf("a")).toBeNull();
    expect(await groupOf("b")).toBeNull();
    expect((await groupOf("heronCopy"))?.state ?? null).not.toBe("linked");
    expect((await groupOf("heronRaw"))?.state ?? null).not.toBe("linked");
    // 13 files: one moose, one suggested moose, one fox, two IMG_5, and both species' copies.
    expect(await visible()).toBe(7);

    const roles = await db.query<{ ref: string; role: string }>(`SELECT ref, role FROM originals WHERE user_id = $1`, [
      USER,
    ]);
    const role = (name: string) => roles.rows.find((r) => r.ref.endsWith(name))?.role;
    expect(role("IMG_1.CR3")).toBe("original");
    expect(role("IMG_1-Enhanced-NR.dng")).toBe("edit");
    expect(role("IMG_1-2.jpg")).toBe("export");
  });

  it("shows the newest edit and lists every file, the shown one first", async () => {
    const res = await call("GET", `/api/captures/${ids.fox3}/versions`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.groupCaptureId).toBe(ids.raw);
    expect(body.files).toHaveLength(5);
    expect(body.files[0]).toMatchObject({ captureId: ids.dng, shown: true, role: "edit", format: "DNG" });
    // The group's capture now shows the DNG's photo row.
    const shown = await db.query(
      `SELECT capture_id FROM photos p JOIN captures c ON c.current_photo_id = p.id WHERE c.id = $1`,
      [ids.raw],
    );
    expect(shown.rows[0].capture_id).toBe(ids.raw);
  });

  it("tells the phone a RAW showing its edit is an edited photo with a RAW, not RAW only", async () => {
    const { capturesById } = await import("../sync/changes.js");
    const sent = await capturesById(db, USER, [ids.raw]);
    expect(sent.get(ids.raw)?.photo?.raw).toBe("with");
  });

  it("uses an export as the photo and undoes it", async () => {
    const res = await call("POST", `/api/captures/${ids.raw}/versions/show`, { captureId: ids.fox2 });
    expect(res.json()).toEqual({ shownCaptureId: ids.dng });
    let files = (await call("GET", `/api/captures/${ids.raw}/versions`)).json().files;
    expect(files[0]).toMatchObject({ captureId: ids.fox2, shown: true, width: 80 });
    await call("POST", `/api/captures/${ids.raw}/versions/show`, { captureId: ids.dng });
    files = (await call("GET", `/api/captures/${ids.raw}/versions`)).json().files;
    expect(files[0]).toMatchObject({ captureId: ids.dng, shown: true });
  });

  it("moves what was read from each photo along with it, both ways", async () => {
    const { captureShowing } = await import("../species/detectAndCrop.js");
    const photoOf = async (id: string) =>
      (await db.query(`SELECT current_photo_id FROM captures_all WHERE id = $1`, [id])).rows[0].current_photo_id;
    const [edit, exported] = [await photoOf(ids.raw), await photoOf(ids.fox2)];
    // The edit has every reading; the export only a search vector.
    for (const [capture, photo, v] of [
      [ids.raw, edit, 1],
      [ids.fox2, exported, 2],
    ] as const) {
      await db.query(`INSERT INTO capture_embeddings (capture_id, embedding, model_version) VALUES ($1, $2, 'm')`, [
        capture,
        [v],
      ]);
      await db.query(`UPDATE captures_all SET subject_count = $2, subject_score = $3 WHERE id = $1`, [
        capture,
        v,
        v / 10,
      ]);
      if (v === 1)
        await db.query(
          `INSERT INTO capture_scenes (capture_id, photo_id, model_version, labels, colors) VALUES ($1, $2, 'm', '{}', '{}')`,
          [capture, photo],
        );
    }
    const readings = async (id: string) =>
      (
        await db.query(
          `SELECT c.current_photo_id AS photo, c.subject_count AS count, c.subject_score AS score, e.embedding AS vector, s.photo_id AS scene
           FROM captures_all c LEFT JOIN capture_embeddings e ON e.capture_id = c.id
           LEFT JOIN capture_scenes s ON s.capture_id = c.id WHERE c.id = $1`,
          [id],
        )
      ).rows[0];
    const ofEdit = { photo: edit, count: 1, score: 0.1, vector: [1], scene: edit };
    const ofExport = { photo: exported, count: 2, score: 0.2, vector: [2], scene: null };

    await call("POST", `/api/captures/${ids.raw}/versions/show`, { captureId: ids.fox2 });
    expect(await readings(ids.raw)).toEqual(ofExport);
    // A reading still running when the photo moved is saved where the photo is now.
    expect(await captureShowing(exported)).toBe(ids.raw);
    await call("POST", `/api/captures/${ids.raw}/versions/show`, { captureId: ids.dng });
    expect(await readings(ids.raw)).toEqual(ofEdit);
    expect(await readings(ids.fox2)).toEqual(ofExport);
  });

  it("splits a version out and links it back", async () => {
    const split = await call("POST", `/api/captures/${ids.moose6}/versions/split`);
    expect(split.json()).toEqual({ groupCaptureId: ids.moose });
    expect(await visible()).toBe(8);
    expect(await groupOf("moose6")).toMatchObject({ state: "dismissed" });

    // A rerun never re-links what a person split.
    await db.query(`UPDATE originals SET role = NULL WHERE capture_id = $1`, [ids.moose6]);
    await runPass();
    expect(await groupOf("moose6")).toMatchObject({ state: "dismissed" });

    const undo = await call("POST", `/api/captures/${ids.moose6}/versions/link`, { groupCaptureId: ids.moose });
    expect(undo.statusCode).toBe(200);
    expect(await groupOf("moose6")).toMatchObject({ state: "linked", evidence: "document_id" });
    expect(await visible()).toBe(7);
  });

  it("refuses nesting groups", async () => {
    const res = await call("POST", `/api/captures/${ids.raw}/versions/link`, { groupCaptureId: ids.a });
    expect(res.statusCode).toBe(409);
  });

  it("confirms suggested groups and undoes a confirmation", async () => {
    const list = (await call("GET", "/api/captures/version-suggestions")).json().suggestions;
    // The press filed under two species is offered for a person to decide, never linked.
    expect(list).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ captureId: ids.other, groupCaptureId: ids.moose }),
        expect.objectContaining({ captureId: ids.heronCopy, groupCaptureId: ids.heronRaw }),
      ]),
    );
    expect(list).toHaveLength(2);
    const accept = await call("POST", "/api/captures/version-suggestions/accept", { captureIds: [ids.other] });
    expect(accept.json()).toEqual({ linked: [ids.other] });
    expect(await groupOf("other")).toMatchObject({ state: "linked", evidence: "suggested" });
    expect(await visible()).toBe(6);
    await call("POST", `/api/captures/${ids.other}/versions/split`);
    expect(await visible()).toBe(7);
  });

  it("makes a version the main file, the old main file and the other versions moving under it", async () => {
    expect((await call("POST", `/api/captures/${ids.fox2}/versions/promote`)).json()).toEqual({ ok: true });
    expect(await groupOf("fox2")).toBeNull();
    expect(await groupOf("raw")).toMatchObject({ group_capture_id: ids.fox2, state: "linked" });
    expect(await groupOf("fox3")).toMatchObject({ group_capture_id: ids.fox2, state: "linked" });
    const hidden = await db.query<{ id: string; hidden: boolean }>(
      `SELECT id, hidden_at IS NOT NULL AS hidden FROM captures_all WHERE id = ANY($1)`,
      [[ids.fox2, ids.raw]],
    );
    expect(Object.fromEntries(hidden.rows.map((r) => [r.id, r.hidden]))).toEqual({
      [ids.fox2]: false,
      [ids.raw]: true,
    });
    // Only a linked version can be made the main file.
    expect((await call("POST", `/api/captures/${ids.fox2}/versions/promote`)).statusCode).toBe(404);
  });

  it("undoes a link the rules made between two species, leaving the photo undecided", async () => {
    // As an older pass left it: the copy under another species hidden behind the RAW.
    await db.query(`DELETE FROM capture_versions WHERE capture_id = $1`, [ids.heronCopy]);
    await db.query(
      `INSERT INTO capture_versions (capture_id, group_capture_id, user_id, evidence, state, hid_capture)
       VALUES ($1, $2, $3, 'time_serial_suffix', 'linked', true)`,
      [ids.heronCopy, ids.heronRaw, USER],
    );
    await db.query(`UPDATE captures_all SET hidden_at = now() WHERE id = $1`, [ids.heronCopy]);
    const { unlinkAcrossSpecies } = await import("./versionGrouping.js");
    expect(await unlinkAcrossSpecies()).toBeGreaterThanOrEqual(1);
    expect(await groupOf("heronCopy")).toBeNull();
    const shown = await db.query(`SELECT hidden_at FROM captures_all WHERE id = $1`, [ids.heronCopy]);
    expect(shown.rows[0].hidden_at).toBeNull();
  });

  it("a species correction carries the photo's linked versions with it, so they stay linked", async () => {
    const { reassignCaptureSpecies } = await import("../captures/routes.js");
    const group = (await groupOf("moose2")).group_capture_id;
    expect(await reassignCaptureSpecies(USER, group, OTHER_SPECIES, console)).toEqual({ ok: true });
    const species = await db.query(
      `SELECT DISTINCT c.species_id FROM capture_versions cv JOIN captures_all c ON c.id = cv.capture_id
        WHERE cv.group_capture_id = $1 AND cv.state = 'linked'`,
      [group],
    );
    expect(species.rows).toEqual([{ species_id: OTHER_SPECIES }]);
    const { unlinkAcrossSpecies } = await import("./versionGrouping.js");
    await unlinkAcrossSpecies();
    expect(await groupOf("moose2")).toMatchObject({ group_capture_id: group, state: "linked" });
  });

  it("is idempotent", async () => {
    const before = await db.query(`SELECT capture_id, state FROM capture_versions WHERE user_id = $1 ORDER BY 1`, [
      USER,
    ]);
    expect(await runPass()).toEqual({ linked: 0, suggested: 0 });
    const after = await db.query(`SELECT capture_id, state FROM capture_versions WHERE user_id = $1 ORDER BY 1`, [
      USER,
    ]);
    expect(after.rows).toEqual(before.rows);
  });
});
