// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The folder destination: never overwrites, never retires a file the user changed, waits for an
// unplugged drive, and files long names within the filing code's limits.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PublishDestination, PublishItem, Sent } from "./destination.js";

const trashed: string[][] = [];
vi.mock("../lib/originalsWrite.js", async (load) => ({
  ...(await load<typeof import("../lib/originalsWrite.js")>()),
  moveToSystemTrash: async (files: string[]) => void trashed.push(files),
}));

const url = process.env.TEST_DATABASE_URL;
const OWNER = "eeeeeeee-0000-4000-8000-000000000b01";
const SPECIES = "eeeeeeee-0000-4000-8000-000000000b11";
const LONG = "Long".repeat(50);
const OTHER = "eeeeeeee-0000-4000-8000-000000000b21";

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

  const refOf = (s: Sent) => (typeof s === "string" ? s : s.ref);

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

  it("copies land whole under the photo's name; partials a crash left are cleared, nothing else", async () => {
    const d = path.join(out, "partials");
    mkdirSync(d);
    const a = folder.folderAdapter(await destWith({ path: d, layout: "flat" }));
    const old = new Date(Date.now() - 3600_000);
    for (const name of [".crane.jpg.lifer-partial", ".gone.jpg.lifer-partial", "notes.lifer-partial"]) {
      writeFileSync(path.join(d, name), "half");
      utimesSync(path.join(d, name), old, old);
    }
    writeFileSync(path.join(d, ".fresh.jpg.lifer-partial"), "still copying");
    const r = await rendered("crane.jpg", "crane", "crane.jpg.xmp");
    expect(refOf(await a.send(r.file, r.item))).toBe("crane.jpg");
    expect(readdirSync(d).sort()).toEqual([
      ".fresh.jpg.lifer-partial",
      "crane.jpg",
      "crane.jpg.xmp",
      "notes.lifer-partial",
    ]);
  });

  it("a metadata change replaces Lifer's own copy in place; one the user changed gets a new name", async () => {
    const a = folder.folderAdapter(await destWith({ path: out, layout: "flat" }));
    const first = await rendered("wren.jpg", "wren v1");
    expect(await a.send(first.file, first.item)).toBe("wren.jpg");
    const second = await rendered("wren.jpg", "wren v2");
    const swap = { previousRef: "wren.jpg", replaceSha1: first.item.sha1 };
    expect(await a.send(second.file, { ...second.item, ...swap })).toBe("wren.jpg");
    expect(readFileSync(path.join(out, "wren.jpg"), "utf8")).toBe("wren v2");
    expect(readdirSync(out).filter((f) => f.includes("wren"))).toEqual(["wren.jpg"]);
    // Changed by the user since: theirs, so the new copy takes a new name.
    writeFileSync(path.join(out, "wren.jpg"), "wren cropped");
    const third = await rendered("wren.jpg", "wren v3");
    expect(await a.send(third.file, { ...third.item, previousRef: "wren.jpg", replaceSha1: second.item.sha1 })).toBe(
      "wren (2).jpg",
    );
    expect(readFileSync(path.join(out, "wren.jpg"), "utf8")).toBe("wren cropped");
  });

  it("a sidecar render wrote goes beside the copy, paired with its name", async () => {
    const a = folder.folderAdapter(await destWith({ path: out, layout: "flat" }));
    writeFileSync(path.join(out, "frog.heic"), "taken");
    const r = await rendered("frog.heic", "heic bytes", "frog.heic.xmp");
    expect(refOf(await a.send(r.file, r.item))).toBe("frog (2).heic");
    expect(existsSync(path.join(out, "frog (2).heic.xmp"))).toBe(true);
  });

  it("a metadata change refreshes Lifer's sidecar beside the same copy; a retire takes it along", async () => {
    const a = folder.folderAdapter(await destWith({ path: out, layout: "flat" }));
    const first = await rendered("newt.heic", "newt bytes", "newt.heic.xmp");
    const sent = await a.send(first.file, first.item);
    expect(sent).toEqual({ ref: "newt.heic", sidecars: { "newt.heic.xmp": expect.any(String) } });
    const { sidecars } = sent as Exclude<Sent, string>;
    await db.query(
      `INSERT INTO publish_ledger (destination_id, capture_id, original_id, source_sha256, sent_sha1, metadata_hash,
                                   remote_ref, sidecars) VALUES ($1, $2, gen_random_uuid(), 's', $3, 'm', $4, $5)`,
      [destId, captureId, first.item.sha1, "newt.heic", JSON.stringify(sidecars)],
    );
    // Same image bytes: not taken as already there, so send can refresh the sidecar.
    expect((await a.existing([first.item], new AbortController().signal)).size).toBe(0);
    await db.query(`DELETE FROM publish_ledger WHERE destination_id = $1`, [destId]);
    const changed = await rendered("newt.heic", "newt bytes");
    writeFileSync(path.join(path.dirname(changed.file), "newt.heic.xmp"), "<xmp>new</xmp>");
    const again = await a.send(changed.file, { ...changed.item, previousRef: "newt.heic", previousSidecars: sidecars });
    expect(refOf(again)).toBe("newt.heic");
    expect(readFileSync(path.join(out, "newt.heic.xmp"), "utf8")).toBe("<xmp>new</xmp>");
    // One the user edited since is theirs: left as it is.
    writeFileSync(path.join(out, "newt.heic.xmp"), "<xmp>user</xmp>");
    const third = await rendered("newt.heic", "newt bytes", "newt.heic.xmp");
    const kept = await a.send(third.file, {
      ...third.item,
      previousSidecars: (again as Exclude<Sent, string>).sidecars,
    });
    expect(kept).toBe("newt.heic");
    expect(readFileSync(path.join(out, "newt.heic.xmp"), "utf8")).toBe("<xmp>user</xmp>");
    // Retired with Lifer's sidecar while its bytes are Lifer's; a sidecar the user changed stays.
    trashed.length = 0;
    const toad = await rendered("toad.heic", "toad bytes", "toad.heic.xmp");
    const toadSent = (await a.send(toad.file, toad.item)) as Exclude<Sent, string>;
    await a.retire(toadSent.ref, toad.item.sha1, toadSent.sidecars);
    expect(trashed).toEqual([[path.join(out, "toad.heic"), path.join(out, "toad.heic.xmp")]]);
    trashed.length = 0;
    await a.retire("newt.heic", first.item.sha1, sidecars);
    expect(trashed).toEqual([[path.join(out, "newt.heic")]]);
    trashed.length = 0;
  });

  it("existing matches by ledger path and SHA-1", async () => {
    const a = folder.folderAdapter(await destWith({ path: out, layout: "flat" }));
    const r = await rendered("owl.jpg", "owl");
    const ref = refOf(await a.send(r.file, r.item));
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

  it("with the ledger lost, identical copies and sidecars on disk are already there; nothing is written", async () => {
    const d = path.join(out, "lost-ledger");
    mkdirSync(d);
    const a = folder.folderAdapter(await destWith({ path: d, layout: "flat" }));
    const signal = new AbortController().signal;
    writeFileSync(path.join(d, "ibis.jpg"), "the user's own");
    const jpg = await rendered("ibis.jpg", "ibis copy");
    const heic = await rendered("teal.heic", "teal bytes", "teal.heic.xmp");
    const jpgRef = refOf(await a.send(jpg.file, jpg.item));
    const heicSent = await a.send(heic.file, heic.item);
    const before = readdirSync(d).map((f) => [f, readFileSync(path.join(d, f), "utf8")]);
    const items = [
      { ...jpg.item, file: jpg.file },
      { ...heic.item, captureId: OTHER, file: heic.file },
    ];
    const there = await a.existing(items, signal);
    expect(there.get(captureId)).toBe(jpgRef);
    expect(there.get(OTHER)).toEqual(heicSent);
    expect(jpgRef).toBe("ibis (2).jpg");
    // A sidecar that differs now goes to send, which leaves the user's version alone.
    writeFileSync(path.join(d, "teal.heic.xmp"), "<xmp>user</xmp>");
    expect((await a.existing(items, signal)).has(OTHER)).toBe(false);
    writeFileSync(path.join(d, "teal.heic.xmp"), "<xmp/>");
    expect(readdirSync(d).map((f) => [f, readFileSync(path.join(d, f), "utf8")])).toEqual(before);
  });

  it("a file the user edited in the folder is never retired; Lifer's own goes to the trash", async () => {
    const a = folder.folderAdapter(await destWith({ path: out, layout: "flat" }));
    const r = await rendered("hawk.jpg", "hawk");
    const ref = refOf(await a.send(r.file, r.item));
    writeFileSync(path.join(out, ref), "cropped by the user");
    await a.retire(ref, r.item.sha1);
    expect(trashed).toEqual([]);
    const ours = await rendered("kite.jpg", "kite");
    const kite = refOf(await a.send(ours.file, ours.item));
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
    const ref = refOf(await a.send(r.file, r.item));
    expect(existsSync(path.join(out, ref))).toBe(true);
    const parts = ref.split(path.sep);
    // Filed under the trip's own folder, as the library files it.
    expect(parts[0]).toBe(`${LONG} Trip`);
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) expect(Buffer.byteLength(part)).toBeLessThanOrEqual(255);
  });
});
