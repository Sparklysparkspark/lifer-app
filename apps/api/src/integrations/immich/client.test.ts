import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import recordedJson from "./__fixtures__/immich-publish.json" with { type: "json" };
import { ImmichClient } from "./client.js";

const recorded = recordedJson as Record<string, unknown>;

const asset = (id: string) => ({ id, type: "IMAGE", checksum: id, originalFileName: `${id}.jpg`, updatedAt: "" });

describe("ImmichClient.albumAssets", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("pages through search when the album has no asset list (Immich 3)", async () => {
    const searches: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init: RequestInit = {}) => {
        const u = new URL(String(input));
        if (u.pathname === "/api/albums/al1") return Response.json({ id: "al1", albumName: "Birds", assetCount: 3 });
        const body = JSON.parse(String(init.body));
        searches.push(body);
        return Response.json(
          body.page === 1
            ? { assets: { items: [asset("a"), asset("b")], nextPage: "2" } }
            : { assets: { items: [asset("c")], nextPage: null } },
        );
      }),
    );
    const assets = await new ImmichClient("http://192.168.1.50:2283", "k").albumAssets("al1");
    expect(assets.map((a) => a.id)).toEqual(["a", "b", "c"]);
    expect(searches).toEqual([
      { albumIds: ["al1"], page: 1, size: 1000, withExif: true },
      { albumIds: ["al1"], page: 2, size: 1000, withExif: true },
    ]);
  });

  it("uses the album's own list on older Immich", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ id: "al1", assets: [asset("a")] })),
    );
    const assets = await new ImmichClient("http://192.168.1.50:2283", "k").albumAssets("al1");
    expect(assets.map((a) => a.id)).toEqual(["a"]);
  });
});

describe("ImmichClient publish calls", () => {
  type Call = { method: string; path: string; body: unknown };
  let calls: Call[];
  afterEach(() => vi.unstubAllGlobals());

  /** Answers from the recorded responses; `version` picks the server's version, `answers` overrides by key. */
  function fakeImmich(version: "1.132" | "1.133" | "4.0", answers: Record<string, [number, unknown]> = {}) {
    calls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init: RequestInit = {}) => {
        const method = init.method ?? "GET";
        const path = new URL(String(input)).pathname;
        const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
        calls.push({ method, path, body });
        const key = `${method} ${path}`;
        const [status, json] =
          answers[key] ??
          (key === "GET /api/server/version"
            ? [200, recorded[`${key} (${version})`]]
            : key === "POST /api/assets"
              ? [201, recorded["POST /api/assets (created)"]]
              : [200, recorded[key] ?? []]);
        return Response.json(json, { status });
      }),
    );
    return new ImmichClient("http://192.168.1.50:2283", "k");
  }

  it("checks 2,500 files in three calls of at most 1,000 and answers every one", async () => {
    const client = fakeImmich("4.0");
    let n = 0;
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const { assets } = JSON.parse(String(init?.body)) as { assets: { id: string; checksum: string }[] };
      calls.push({ method: "POST", path: "", body: assets.length });
      return Response.json({ results: assets.map((a) => ({ id: a.id, action: n++ % 2 ? "reject" : "accept" })) });
    });
    const items = Array.from({ length: 2500 }, (_, i) => ({ id: `c${i}`, sha1: "a".repeat(40) }));
    const results = await client.checkUploads(items);
    expect(calls.map((c) => c.body)).toEqual([1000, 1000, 500]);
    expect(results.map((r) => r.id)).toEqual(items.map((i) => i.id));
  });

  it("reads Immich's recorded duplicate answer", async () => {
    const results = await fakeImmich("4.0").checkUploads([
      { id: "c1", sha1: "a".repeat(40) },
      { id: "c2", sha1: "b".repeat(40) },
    ]);
    expect(calls[0].body).toEqual({
      assets: [
        { id: "c1", checksum: "a".repeat(40) },
        { id: "c2", checksum: "b".repeat(40) },
      ],
    });
    expect(results[1]).toMatchObject({ action: "reject", reason: "duplicate", assetId: expect.any(String) });
  });

  async function uploadOn(version: "1.132" | "4.0") {
    const dir = await mkdtemp(join(tmpdir(), "immich-upload-"));
    const file = join(dir, "kestrel.jpg");
    await writeFile(file, "jpeg bytes");
    try {
      const res = await fakeImmich(version).upload(file, {
        fileCreatedAt: "2024-05-01T10:00:00.000Z",
        fileModifiedAt: "2024-05-02T10:00:00.000Z",
        filename: "Kestrel.jpg",
      });
      const form = calls.find((c) => c.path === "/api/assets")?.body as FormData;
      const asset = form.get("assetData") as File;
      return { res, form, asset: { name: asset.name, text: await asset.text() } };
    } finally {
      await rm(dir, { recursive: true });
    }
  }

  it("uploads with deviceAssetId and deviceId below Immich 3", async () => {
    const { res, form, asset } = await uploadOn("1.132");
    expect(res).toEqual({ id: expect.any(String), status: "created" });
    expect(asset).toEqual({ name: "Kestrel.jpg", text: "jpeg bytes" });
    expect([...form.keys()]).toEqual(["deviceAssetId", "deviceId", "fileCreatedAt", "fileModifiedAt", "assetData"]);
    expect(form.get("fileCreatedAt")).toBe("2024-05-01T10:00:00.000Z");
  });

  it("uploads without them from Immich 3 on", async () => {
    const { form, asset } = await uploadOn("4.0");
    expect(asset).toEqual({ name: "Kestrel.jpg", text: "jpeg bytes" });
    expect([...form.keys()]).toEqual(["fileCreatedAt", "fileModifiedAt", "assetData"]);
  });

  it("passes a duplicate answer through", async () => {
    const dir = await mkdtemp(join(tmpdir(), "immich-upload-"));
    await writeFile(join(dir, "a.jpg"), "x");
    const client = fakeImmich("4.0", { "POST /api/assets": [200, recorded["POST /api/assets (duplicate)"]] });
    const meta = { fileCreatedAt: "2024-05-01T10:00:00Z", fileModifiedAt: "2024-05-01T10:00:00Z", filename: "a.jpg" };
    expect((await client.upload(join(dir, "a.jpg"), meta)).status).toBe("duplicate");
    await rm(dir, { recursive: true });
  });

  it("says plainly when the key can't upload", async () => {
    const dir = await mkdtemp(join(tmpdir(), "immich-upload-"));
    await writeFile(join(dir, "a.jpg"), "x");
    const client = fakeImmich("4.0", { "POST /api/assets": [403, recorded["POST /api/assets (403)"]] });
    const meta = { fileCreatedAt: "2024-05-01T10:00:00Z", fileModifiedAt: "2024-05-01T10:00:00Z", filename: "a.jpg" };
    await expect(client.upload(join(dir, "a.jpg"), meta)).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining("API key isn't allowed"),
    });
    await rm(dir, { recursive: true });
  });

  it("creates an album and adds to it", async () => {
    const client = fakeImmich("4.0");
    const album = await client.createAlbum("Kenya 2024", ["0e9a7f10-0000-4000-8000-0000000000f1"]);
    const added = await client.addToAlbum(album.id, ["0e9a7f10-0000-4000-8000-0000000000f1", "dup"]);
    expect(album.albumName).toBe("Kenya 2024");
    expect(added.map((a) => a.success)).toEqual([true, false]);
    expect(calls.map(({ method, path, body }) => [method, path, body])).toEqual([
      ["POST", "/api/albums", { albumName: "Kenya 2024", assetIds: ["0e9a7f10-0000-4000-8000-0000000000f1"] }],
      ["PUT", `/api/albums/${album.id}/assets`, { ids: ["0e9a7f10-0000-4000-8000-0000000000f1", "dup"] }],
    ]);
  });

  it.each([
    ["1.132", "PUT", { isArchived: true }],
    ["1.133", "PUT", { visibility: "archive" }],
    ["4.0", "PATCH", { visibility: "archive" }],
  ] as const)("archives on Immich %s with %s %o", async (version, method, change) => {
    const client = fakeImmich(version);
    await client.archive(["x"]);
    await client.archive(["y"]);
    expect(calls.filter((c) => c.path === "/api/server/version")).toHaveLength(1);
    expect(calls.filter((c) => c.path === "/api/assets")).toEqual([
      { method, path: "/api/assets", body: { ids: ["x"], ...change } },
      { method, path: "/api/assets", body: { ids: ["y"], ...change } },
    ]);
  });
});
