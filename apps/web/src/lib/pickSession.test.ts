import { describe, expect, it } from "vitest";
import { pickedFiles, pickItems, type PickFile } from "./pickSession";

const at = (path: string): PickFile => ({
  name: path.split("/").pop()!,
  path,
  file: null,
  mtimeMs: 1,
  fingerprint: null,
});

describe("pickItems", () => {
  it("shows a RAW and its JPEG as one tile, in name order", () => {
    const items = pickItems([at("/a/IMG_10.JPG"), at("/a/IMG_2.CR3"), at("/a/IMG_2.JPG"), at("/a/IMG_10.CR3")]);
    expect(items.map((i) => [i.shown.name, i.raw?.name])).toEqual([
      ["IMG_2.JPG", "IMG_2.CR3"],
      ["IMG_10.JPG", "IMG_10.CR3"],
    ]);
    expect(pickedFiles(items)).toHaveLength(4);
  });

  it("keeps same-named files from different folders, and lone RAWs, apart", () => {
    const items = pickItems([at("/a/IMG_1.CR3"), at("/b/IMG_1.JPG"), at("/a/IMG_3.NEF")]);
    expect(items.map((i) => [i.shown.path, i.raw])).toEqual([
      ["/a/IMG_1.CR3", null],
      ["/b/IMG_1.JPG", null],
      ["/a/IMG_3.NEF", null],
    ]);
  });
});
