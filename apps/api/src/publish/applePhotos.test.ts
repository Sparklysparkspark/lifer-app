// The Apple Photos destination with a fake script runner and database: no script ever reaches a
// real Photos library.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("@lifer/core/db.js", () => ({ pool: { query: (...args: unknown[]) => query(...args) } }));
let onMac = true;
vi.mock("../integrations/applePhotos/routes.js", () => ({ applePhotosAvailable: () => onMac }));
vi.mock("../uploads/exif.js", () => ({ extractKeywords: () => Promise.resolve(["Bald Eagle", "Family Trips"]) }));

import {
  ADD_TO_ALBUM_SCRIPT,
  ApplePhotosError,
  IMPORT_SCRIPT,
  LOOKUP_SCRIPT,
  SET_KEYWORDS_SCRIPT,
} from "../integrations/applePhotos/scripts.js";
import type { Runner } from "../integrations/applePhotos/send.js";
import type { PublishDestination, PublishItem } from "./destination.js";
import { applePhotosAdapter } from "./applePhotos.js";
import { fileSha1 } from "./render.js";

const USER = "00000000-0000-4000-8000-000000000001";
const CAP = "00000000-0000-4000-8000-00000000000a";
const TAKEN = new Date("2026-05-03T14:00:00Z");
const daysSecs = (ms: number) => `${Math.floor(ms / 86_400_000)},${Math.floor((ms % 86_400_000) / 1000)}`;
const dest = { id: "d1", userId: USER, kind: "applePhotos" } as PublishDestination;
const item = (over: Partial<PublishItem> = {}): PublishItem => ({
  captureId: CAP,
  filename: 'Eagle "1".JPG',
  takenAt: TAKEN,
  sha1: "abc",
  albums: [],
  previousRef: null,
  ...over,
});

let remembered: Map<string, string[]>;
beforeEach(() => {
  onMac = true;
  remembered = new Map();
  query.mockReset();
  query.mockImplementation(async (sql: string, params: unknown[]) => {
    if (sql.includes("SELECT photos_id"))
      return { rows: [...remembered].map(([photos_id, keywords]) => ({ photos_id, keywords })) };
    if (sql.includes("INSERT INTO apple_photos_keywords")) remembered.set(params[1] as string, params[2] as string[]);
    return { rows: [] };
  });
});

/** A Photos that holds `inPhotos` (file name to id) and gives imports the id "NEW-1". */
function fakePhotos(inPhotos: Record<string, string> = {}, fail?: Error) {
  const calls: Array<{ script: string; args: string[] }> = [];
  const runner: Runner = {
    pause: () => Promise.resolve(),
    run: async (script, args) => {
      calls.push({ script, args });
      if (fail) throw fail;
      if (script === LOOKUP_SCRIPT)
        return [
          ...args.filter((n) => inPhotos[n]).map((n) => `${n}\t${inPhotos[n]}\t${daysSecs(TAKEN.getTime())}`),
          "tz\t0",
        ].join("\n");
      if (script === IMPORT_SCRIPT) return "NEW-1";
      if (script === SET_KEYWORDS_SCRIPT) return ["0", ...args.slice(2 + Number(args[1]))].join("\n");
      return "";
    },
  };
  return { runner, calls };
}

const signal = new AbortController().signal;

describe("applePhotosAdapter", () => {
  let dir: string;
  let keep: string;
  let file: string;
  let sha1: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "lifer-publish-photos-"));
    keep = path.join(dir, "keep");
    file = path.join(dir, 'Eagle "1".JPG');
    await writeFile(file, "jpeg bytes");
    sha1 = await fileSha1(file);
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("passes paths and album names as arguments, never inside the script text", async () => {
    const { runner, calls } = fakePhotos();
    const a = applePhotosAdapter(dest, runner, keep);
    expect(await a.send(file, item({ sha1 }))).toBe("NEW-1");
    await a.addToAlbums(["NEW-1"], ['Family "Trips"', 'Family "Trips"']);
    expect(calls).toEqual([
      { script: IMPORT_SCRIPT, args: [path.join(keep, "d1", CAP, sha1, 'Eagle "1".JPG')] },
      { script: ADD_TO_ALBUM_SCRIPT, args: ['Family "Trips"', "NEW-1"] },
    ]);
    for (const s of [IMPORT_SCRIPT, ADD_TO_ALBUM_SCRIPT]) expect(s).not.toMatch(/Eagle|Trips/);
    // Photos read the keywords from the file; remembered as Lifer's for a later update.
    expect(remembered.get("NEW-1")).toEqual(["Bald Eagle", "Family Trips"]);
  });

  it("imports a lasting copy that outlives the temp file and a retire, since Photos may only reference it", async () => {
    const { runner, calls } = fakePhotos();
    const a = applePhotosAdapter(dest, runner, keep);
    await a.send(file, item({ sha1 }));
    const imported = calls[0].args[0];
    await a.retire("NEW-1", sha1);
    expect(imported.startsWith(keep + path.sep)).toBe(true);
    expect(await readFile(imported, "utf8")).toBe("jpeg bytes");
    // A later version of the moment gets its own copy beside it, never over it.
    const edited = path.join(dir, "edited", 'Eagle "1".JPG');
    await mkdir(path.dirname(edited), { recursive: true });
    await writeFile(edited, "edited bytes");
    await a.send(edited, item({ sha1: await fileSha1(edited) }));
    expect(calls.at(-1)!.args[0]).not.toBe(imported);
    expect(await readFile(imported, "utf8")).toBe("jpeg bytes");
  });

  it("a denied Automation permission is not reachable, with the plain message", async () => {
    const { runner } = fakePhotos({}, new ApplePhotosError("automation_denied", "no"));
    const reach = await applePhotosAdapter(dest, runner).reachable(signal);
    expect(reach).toEqual({ ok: false, reason: expect.stringContaining("isn't allowed to control Photos") });
    expect(reach.ok || reach.reason).toContain("Privacy & Security");
  });

  it("is not reachable off a Mac, without running any script", async () => {
    onMac = false;
    const { runner, calls } = fakePhotos();
    expect((await applePhotosAdapter(dest, runner).reachable(signal)).ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("a re-run after a lost ledger finds the photo and doesn't import it again", async () => {
    const { runner, calls } = fakePhotos({ 'Eagle "1".JPG': "PH-1" });
    const a = applePhotosAdapter(dest, runner);
    expect(await a.existing([item()], signal)).toEqual(new Map([[CAP, "PH-1"]]));
    expect(calls.map((c) => c.script)).toEqual([LOOKUP_SCRIPT]);
  });

  it("an item it sent before gets its keywords updated in place, not imported again", async () => {
    remembered.set("PH-1", ["Osprey"]);
    const { runner, calls } = fakePhotos({ 'Eagle "1".JPG': "PH-1" });
    const a = applePhotosAdapter(dest, runner);
    const sent = item({ previousRef: "PH-1" });
    // Not "already there": the engine sends it, and send only changes its keywords.
    expect((await a.existing([sent], signal)).size).toBe(0);
    expect(await a.send("/tmp/x.JPG", sent)).toBe("PH-1");
    expect(calls.at(-1)).toEqual({
      script: SET_KEYWORDS_SCRIPT,
      args: ["PH-1", "1", "Osprey", "Bald Eagle", "Family Trips"],
    });
    expect(calls.some((c) => c.script === IMPORT_SCRIPT)).toBe(false);
    expect(remembered.get("PH-1")).toEqual(["Bald Eagle", "Family Trips"]);
  });

  it("retires a replaced edit with a keyword, and an item already gone is fine", async () => {
    const { runner, calls } = fakePhotos();
    await applePhotosAdapter(dest, runner).retire("PH-1", "abc");
    expect(calls).toEqual([{ script: SET_KEYWORDS_SCRIPT, args: ["PH-1", "0", "Replaced"] }]);
    const gone = fakePhotos({}, new ApplePhotosError(null, 'Can’t get media item id "PH-1". (-1728)'));
    await expect(applePhotosAdapter(dest, gone.runner).retire("PH-1", "abc")).resolves.toBeUndefined();
  });
});
