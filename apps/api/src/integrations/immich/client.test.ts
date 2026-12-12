import { afterEach, describe, expect, it, vi } from "vitest";
import { ImmichClient } from "./client.js";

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
