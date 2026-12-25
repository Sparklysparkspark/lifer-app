// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The folder destination: never overwrites, never retires a file the user changed, waits for an
// unplugged drive, and files long names within the filing code's limits.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PublishDestination, PublishItem } from "./destination.js";

const trashed: string[][] = [];
vi.mock("../lib/originalsWrite.js", async (load) => ({
  ...(await load<typeof import("../lib/originalsWrite.js")>()),
  moveToSystemTrash: async (files: string[]) => void trashed.push(files),
}));

const url = process.env.TEST_DATABASE_URL;
const OWNER = "eeeeeeee-0000-4000-8000-000000000b01";
const SPECIES = "eeeeeeee-0000-4000-8000-000000000b11";
const LONG = "Long".repeat(50);

describe.skipIf(!url)("folder destination", () => {
  let db: pg.Pool;
  let dir: string;
  let out: string;
  let folder: typeof import("./folder.js");
  let render: typeof import("./render.js");
  let destination: typeof import("./destination.js");
  let destId: string;
  let captureId: string;

  const destWith = async (config: Record<string, unknown>): Promise<PublishDestination> => {
    await db.query(`UPDATE publish_destinations SET config = $2 WHERE id = $1`, [destId, JSON.stringify(config)]);
    return (await destination.loadDestination(destId, OWNER))!;
  };
  /** A rendered copy in its own temp folder, as render.ts leaves it. */
  const rendered = async (name: string, bytes: string, sidecar?: string) => {
    const d = mkdtempSync(path.join(dir, "render-"));
    const file = path.join(d, name);
    writeFileSync(file, bytes);
    if (sidecar) writeFileSync(path.join(d, sidecar), "<xmp/>");
    const item: PublishItem = {
      captureId,
      filename: name,
      takenAt: null,
      sha1: await render.fileSha1(file),
      albums: [],
      previousRef: null,
    };
    return { file, item };
  };

  async function cleanup() {
    await db.query(`DELETE FROM users WHERE id = $1`, [OWNER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "lifer-publish-folder-"));
    out = path.join(dir, "out");
    mkdirSync(out);
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = path.join(dir, "library");
    process.env.APP_DATA_DIR = path.join(dir, "app-data");
    process.env.SINGLE_USER_MODE = "1";
    process.env.LIFER_APP_BUILD = "beaver";
    db = new pg.Pool({ connectionString: url });
    folder = await import("./folder.js");
    render = await import("./render.js");
    destination = await import("./destination.js");
    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'publish-folder@test', 'x', '{wildlife,general}')`,
      [OWNER],
    );
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 930201, $2, $3, 'aves')`,
      [SPECIES, `Testus ${LONG.toLowerCase()}`, `${LONG} Bird`],
    );
    const trip = (
      await db.query<{ id: string }>(
        `INSERT INTO trips (user_id, name, source_folder, destination_folder) VALUES ($1, $2, $3, $3) RETURNING id`,
        [OWNER, `${LONG} Trip`, path.join(dir, "trips", `${LONG} Trip`)],
      )
    ).rows[0].id;
    captureId = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, species_id, fingerprint, domain, taken_at, location_label, trip_id)
         VALUES ($1, $2, 'publish-folder', 'wildlife', '2026-03-14T12:00:00Z', $3, $4) RETURNING id`,
        [OWNER, SPECIES, `${LONG} Place`, trip],
      )
    ).rows[0].id;
    destId = (
      await db.query<{ id: string }>(
        `INSERT INTO publish_destinations (user_id, kind, name, confirmed_at) VALUES ($1, 'folder', 'Backup', now())
         RETURNING id`,
        [OWNER],
      )
    ).rows[0].id;
  }, 60_000);

  afterAll(async () => {
    await cleanup();
    await db.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("same name, other bytes gets ' (2)'; the same bytes again is the same file", async () => {
    const a = folder.folderAdapter(await destWith({ path: out, layout: "flat" }));
    writeFileSync(path.join(out, "bird.jpg"), "the user's own");
    const first = await rendered("bird.jpg", "lifer copy");
    expect(await a.send(first.file, first.item)).toBe("bird (2).jpg");
    expect(readFileSync(path.join(out, "bird.jpg"), "utf8")).toBe("the user's own");
    const again = await rendered("bird.jpg", "lifer copy");
    expect(await a.send(again.file, again.item)).toBe("bird (2).jpg");
    // Same size, other bytes: still a new name.
    const edited = await rendered("bird.jpg", "lifer cop2");
    expect(await a.send(edited.file, edited.item)).toBe("bird (3).jpg");
  });

  it("a sidecar render wrote goes beside the copy, paired with its name", async () => {
    const a = folder.folderAdapter(await destWith({ path: out, layout: "flat" }));
    writeFileSync(path.join(out, "frog.heic"), "taken");
    const r = await rendered("frog.heic", "heic bytes", "frog.heic.xmp");
    expect(await a.send(r.file, r.item)).toBe("frog (2).heic");
    expect(existsSync(path.join(out, "frog (2).heic.xmp"))).toBe(true);
  });

  it("existing matches by ledger path and SHA-1", async () => {
    const a = folder.folderAdapter(await destWith({ path: out, layout: "flat" }));
    const r = await rendered("owl.jpg", "owl");
    const ref = await a.send(r.file, r.item);
    await db.query(
      `INSERT INTO publish_ledger (destination_id, capture_id, original_id, source_sha256, sent_sha1, metadata_hash,
                                   remote_ref) VALUES ($1, $2, gen_random_uuid(), 's', $3, 'm', $4)`,
      [destId, captureId, r.item.sha1, ref],
    );
    const signal = new AbortController().signal;
    expect((await a.existing([r.item], signal)).get(captureId)).toBe(ref);
    writeFileSync(path.join(out, ref), "edited by the user");
    expect((await a.existing([r.item], signal)).size).toBe(0);
    await db.query(`DELETE FROM publish_ledger WHERE destination_id = $1`, [destId]);
  });

  it("a file the user edited in the folder is never retired; Lifer's own goes to the trash", async () => {
    const a = folder.folderAdapter(await destWith({ path: out, layout: "flat" }));
    const r = await rendered("hawk.jpg", "hawk");
    const ref = await a.send(r.file, r.item);
    writeFileSync(path.join(out, ref), "cropped by the user");
    await a.retire(ref, r.item.sha1);
    expect(trashed).toEqual([]);
    const ours = await rendered("kite.jpg", "kite");
    const kite = await a.send(ours.file, ours.item);
    await a.retire(kite, ours.item.sha1);
    expect(trashed).toEqual([[path.join(out, kite)]]);
    await a.retire("../outside.jpg", ours.item.sha1);
    expect(trashed.length).toBe(1);
  });

  it("a folder on an unplugged drive is waiting", async () => {
    const run = await import("./run.js");
    const dest = await destWith({ path: path.join(dir, "Volumes", "Unplugged", "Photos"), layout: "library" });
    const job = run.publishJob(destId);
    expect(run.requestPublish(dest)).toBe(true);
    await job.settled();
    expect(job.status.result).toMatchObject({ state: "waiting" });
    expect((await destination.loadDestination(destId, OWNER))!.lastReason).toMatch(/connect it/);
  });

  it("200-character species and trip names stay within the filing path limits", async () => {
    const a = folder.folderAdapter(await destWith({ path: out, layout: "library" }));
    const r = await rendered("long.jpg", "long");
    const ref = await a.send(r.file, r.item);
    expect(existsSync(path.join(out, ref))).toBe(true);
    const parts = ref.split(path.sep);
    // Filed under the trip's own folder, as the library files it.
    expect(parts[0]).toBe(`${LONG} Trip`);
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) expect(Buffer.byteLength(part)).toBeLessThanOrEqual(255);
  });
});
