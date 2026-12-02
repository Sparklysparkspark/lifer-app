import { describe, expect, it, vi } from "vitest";
import { CoverLoops, pickActive } from "./coverLoops";
import { hubPath, mediaPath } from "./cache";

describe("cover loops", () => {
  it("plays the first card on screen that has a loop", () => {
    expect(
      pickActive(
        ["a", "b", "c"],
        new Map([
          ["c", 1],
          ["b", 1],
        ]),
      ),
    ).toBe("b");
    expect(pickActive(["a"], new Map([["z", 1]]))).toBeNull();
  });

  it("plays one at a time, only while allowed, and moves on as cards come and go", () => {
    const loops = new CoverLoops();
    const changed = vi.fn();
    loops.subscribe(changed);
    const offA = loops.register("a");
    loops.register("b");
    loops.setVisible(["a", "b"]);
    expect(loops.isActive("a")).toBe(false);
    loops.setAllowed(true);
    expect([loops.isActive("a"), loops.isActive("b")]).toEqual([true, false]);
    offA();
    expect(loops.isActive("b")).toBe(true);
    loops.setVisible([]);
    expect(loops.isActive("b")).toBe(false);
    loops.setVisible(["b"]);
    loops.setAllowed(false);
    expect(loops.isActive("b")).toBe(false);
    expect(changed).toHaveBeenCalledTimes(5);
  });

  it("fetches a loop and its poster from the hub as files a player can open", () => {
    expect(hubPath("thumb", "clip~abc")).toBe("/cover-clips/abc/video");
    expect(hubPath("thumb", "clipp~abc")).toBe("/cover-clips/abc/poster");
    expect(mediaPath({ dirs: { thumb: "/t", view: "/v", phone: "/p", full: "/f" } }, "thumb", "clip~abc")).toBe(
      "/t/clip_abc.mp4",
    );
  });
});

describe("a video cover's loop on the phone", () => {
  it("is kept from the hub's mark and shown for the chosen video cover", async () => {
    const { migratedDb } = await import("../store/testDb");
    const { applyHubMark, getSpecies } = await import("../store/marks");
    const db = await migratedDb();
    await db.run(
      "INSERT INTO captures (id, photo_id, scientific_name, taken_at, kind) VALUES ('c1', 'v1', 'Anas acuta', '2025-01-01', 'video')",
    );
    await applyHubMark(
      db,
      {
        scientificName: "Anas acuta",
        state: "collected",
        isTarget: false,
        coverPhotoId: "v1",
        firstCollected: null,
        bestQuality: null,
        cardCropX: null,
        cardCropY: null,
        cardCropSize: null,
        coverClipKey: "k1",
        coverClipSound: true,
      },
      new Date(),
    );
    expect(await getSpecies(db, "Anas acuta")).toMatchObject({
      coverPhotoId: "v1",
      coverClip: "k1",
      coverClipSound: true,
    });
  });
});
