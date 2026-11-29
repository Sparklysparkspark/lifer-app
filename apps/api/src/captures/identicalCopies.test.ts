import { describe, expect, it } from "vitest";
import { copiesIn } from "./identicalCopies.js";

const member = (captureId: string, refs: string[], removable = true) => ({
  captureId,
  removable,
  files: refs.map((ref) => ({ ref, size: 1 })),
});
// Each file's picture: the letter before the dot.
const hashOf = async (ref: string) => (ref.startsWith("?") ? null : ref.split(".")[0]!);

describe("copiesIn", () => {
  it("keeps the shown photo and finds later versions with the same picture", async () => {
    const copies = await copiesIn(
      [member("shown", ["a.1"], false), member("copy", ["a.2"]), member("edit", ["b.1"]), member("copy2", ["b.2"])],
      hashOf,
    );
    // Each copy with the file it repeats, for the review to show side by side.
    expect(copies.map((c) => [c.copy.captureId, c.of.captureId])).toEqual([
      ["copy", "shown"],
      ["copy2", "edit"],
    ]);
  });

  it("keeps a version it can't read, one with any new picture, and one that may not be removed", async () => {
    const copies = await copiesIn(
      [member("shown", ["a.1"], false), member("unread", ["?a"]), member("mixed", ["a.2", "c.1"]), member("raw", ["a.3"], false)],
      hashOf,
    );
    expect(copies).toEqual([]);
  });

  it("never calls a second photo of the very same file a copy", async () => {
    expect(await copiesIn([member("shown", ["a.1"], false), member("same file", ["a.1"])], hashOf)).toEqual([]);
  });
});
