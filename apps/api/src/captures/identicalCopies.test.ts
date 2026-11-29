import { describe, expect, it } from "vitest";
import { defaultKeep, identicalSets } from "./identicalCopies.js";

const member = (captureId: string, refs: string[], removable = true) => ({
  captureId,
  removable,
  files: refs.map((ref) => ({ ref, size: 1 })),
});
// Each file's picture: the letter before the dot.
const hashOf = async (ref: string) => (ref.startsWith("?") ? null : ref.split(".")[0]!);
const ids = (sets: Array<Array<{ captureId: string }>>) => sets.map((s) => s.map((m) => m.captureId));

describe("identicalSets", () => {
  it("groups the files that are the same picture, two or more where one may go", async () => {
    const sets = await identicalSets(
      [
        member("shown", ["a.1"], false),
        member("copy", ["a.2"]),
        member("edit", ["b.1"]),
        member("copy2", ["b.2"]),
        member("alone", ["c.1"]),
      ],
      hashOf,
    );
    expect(ids(sets)).toEqual([
      ["shown", "copy"],
      ["edit", "copy2"],
    ]);
  });

  it("leaves out a file it can't read, a set where nothing may go, and a second photo of one file", async () => {
    const sets = await identicalSets(
      [
        member("raw1", ["d.1"], false),
        member("raw2", ["d.2"], false),
        member("unread", ["?a"]),
        member("same", ["d.1"]),
      ],
      hashOf,
    );
    expect(sets).toEqual([]);
  });
});

describe("defaultKeep", () => {
  it("keeps one that can't go, else the plainest name", () => {
    const f = (id: string, name: string, removable = true) => member(id, [`/x/${name}`], removable);
    expect(defaultKeep([f("b", "IMG_1-3.jpg"), f("a", "IMG_1.jpg"), f("c", "IMG_1-2-2.jpg")]).captureId).toBe("a");
    expect(defaultKeep([f("b", "IMG_1-3.jpg"), f("c", "IMG_1-2.jpg")]).captureId).toBe("c");
    expect(defaultKeep([f("a", "IMG_1.jpg"), f("r", "IMG_1-4.jpg", false)]).captureId).toBe("r");
  });
});
