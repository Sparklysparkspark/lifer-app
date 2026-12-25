// The Immich destination against recorded answers: fetch is faked, so nothing leaves the test.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import recordedJson from "../integrations/immich/__fixtures__/immich-publish.json" with { type: "json" };
import type { PublishDestination, PublishItem } from "./destination.js";

const recorded = recordedJson as Record<string, unknown>;
const link = vi.hoisted(() => ({ value: { serverUrl: "http://192.168.1.50:2283", apiKey: "k" } as object | null }));
vi.mock("../integrations/immich/sync.js", () => ({ loadLink: async () => link.value }));
const { immichAdapter } = await import("./immich.js");

const dest = { id: "d1", userId: "u1", kind: "immich", config: { albums: true } } as unknown as PublishDestination;
const item = (captureId: string, filename = `${captureId}.jpg`): PublishItem => ({
  captureId,
  filename,
  takenAt: new Date("2024-06-01T07:30:00Z"),
  sha1: `sha-${captureId}`,
  albums: [],
  previousRef: null,
});
const LONG = "Family Trips ".repeat(16).slice(0, 200);

type Call = { method: string; path: string; body: unknown };
let calls: Call[];
let answers: Record<string, [number, unknown]>;

beforeEach(() => {
  calls = [];
  answers = {};
  link.value = { serverUrl: "http://192.168.1.50:2283", apiKey: "k" };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const p = new URL(String(input)).pathname;
      calls.push({ method, path: p, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body });
      const key = `${method} ${p}`;
      const [status, json] =
        answers[key] ??
        (key === "GET /api/server/version"
          ? [200, recorded["GET /api/server/version (4.0)"]]
          : key === "GET /api/users/me"
            ? [200, { id: "u", email: "a@example.com" }]
            : key === "POST /api/assets"
              ? [201, recorded["POST /api/assets (created)"]]
              : [200, recorded[key] ?? []]);
      return Response.json(json, { status });
    }),
  );
});

describe("immich destination", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "lifer-publish-immich-"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("is reachable with a link and a working key; waits without a link or while Immich is down", async () => {
    expect(await immichAdapter(dest).reachable(new AbortController().signal)).toEqual({ ok: true });
    answers["GET /api/server/version"] = [503, {}];
    expect(await immichAdapter(dest).reachable(new AbortController().signal)).toEqual({
      ok: false,
      reason: "Immich couldn't answer. Try again later.",
    });
    link.value = null;
    expect(await immichAdapter(dest).reachable(new AbortController().signal)).toEqual({
      ok: false,
      reason: "Link Immich again",
    });
  });

  it("fails on a refused key rather than waiting", async () => {
    answers["GET /api/users/me"] = [401, {}];
    await expect(immichAdapter(dest).reachable(new AbortController().signal)).rejects.toThrow(
      "Immich didn't accept the API key.",
    );
  });

  it("takes Immich's duplicates as already there, by asset id", async () => {
    const there = await immichAdapter(dest).existing([item("c1"), item("c2")], new AbortController().signal);
    expect([...there]).toEqual([["c2", "0e9a7f10-0000-4000-8000-00000000000a"]]);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /api/assets/bulk-upload-check"]);
  });

  it("restores a duplicate from Immich's trash instead of taking it as already there", async () => {
    answers["POST /api/assets/bulk-upload-check"] = [
      200,
      { results: [{ id: "c1", action: "reject", reason: "duplicate", assetId: "a-trashed", isTrashed: true }] },
    ];
    answers["POST /api/trash/restore/assets"] = [200, { count: 1 }];
    const adapter = immichAdapter(dest);
    expect((await adapter.existing([item("c1")], new AbortController().signal)).size).toBe(0);
    expect(await adapter.send("/nowhere/c1.jpg", item("c1"))).toBe("a-trashed");
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /api/assets/bulk-upload-check",
      "POST /api/trash/restore/assets",
    ]);
    expect(calls[1].body).toEqual({ ids: ["a-trashed"] });
  });

  it("uploads a JPEG alone, and a HEIC with the sidecar written beside it", async () => {
    const jpeg = path.join(dir, "jpeg");
    const heic = path.join(dir, "heic");
    await Promise.all([mkdir(jpeg), mkdir(heic)]);
    await writeFile(path.join(jpeg, "a.jpg"), "jpeg bytes");
    await writeFile(path.join(heic, "b.heic"), "heic bytes");
    await writeFile(path.join(heic, "b.xmp"), "<x:xmpmeta/>");
    const adapter = immichAdapter(dest);
    expect(await adapter.send(path.join(jpeg, "a.jpg"), item("c1", "a.jpg"))).toBe(
      "0e9a7f10-0000-4000-8000-0000000000f1",
    );
    await adapter.send(path.join(heic, "b.heic"), item("c2", "b.heic"));
    const [first, second] = calls.filter((c) => c.path === "/api/assets").map((c) => c.body as FormData);
    expect(first.get("sidecarData")).toBeNull();
    expect(first.get("fileCreatedAt")).toBe("2024-06-01T07:30:00.000Z");
    expect(await (second.get("sidecarData") as Blob).text()).toBe("<x:xmpmeta/>");
    expect((second.get("assetData") as File).name).toBe("b.heic");
  });

  it("reuses an album by its exact name, even a 200-character one, and creates a missing one once", async () => {
    answers["GET /api/albums"] = [200, [{ id: "al-long", albumName: LONG, assetCount: 3 }]];
    answers["POST /api/albums"] = [201, { id: "al-new", albumName: "Kenya 2024", assetCount: 1 }];
    answers["PUT /api/albums/al-long/assets"] = [200, []];
    answers["PUT /api/albums/al-new/assets"] = [200, []];
    const adapter = immichAdapter(dest);
    // Two Lifer albums with the same name are one Immich album.
    await adapter.addToAlbums(["r1"], [LONG, "Kenya 2024", "Kenya 2024"]);
    await adapter.addToAlbums(["r2"], ["Kenya 2024", LONG]);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /api/albums",
      "PUT /api/albums/al-long/assets",
      "POST /api/albums",
      "PUT /api/albums/al-new/assets",
      "PUT /api/albums/al-long/assets",
    ]);
    expect(calls[2].body).toEqual({ albumName: "Kenya 2024", assetIds: ["r1"] });
  });

  it("retires a replaced edit by archiving it", async () => {
    await immichAdapter(dest).retire("r1", "sha");
    expect(calls.at(-1)).toMatchObject({ method: "PATCH", path: "/api/assets", body: { ids: ["r1"] } });
  });
});
