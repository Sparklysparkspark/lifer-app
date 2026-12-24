import { describe, expect, it } from "vitest";
import { folderNodes } from "./libraryFolderNodes";

const folders: Parameters<typeof folderNodes>[0] = [
  { key: "d/a", parent: null, name: "A", counts: { wildlife: 2, general: 3 }, connected: true },
  { key: "d/b", parent: null, name: "B", counts: { general: 4 }, connected: false },
];
const name = (m: string) => m.toUpperCase();

describe("folderNodes", () => {
  it("sums the visible modes, drops folders empty for them, marks a mode only when several show", () => {
    expect(folderNodes(folders, ["general"], name, "Not connected").map((n) => [n.key, n.count, n.hint])).toEqual([
      ["d/a", 3, undefined],
      ["d/b", 4, "Not connected"],
    ]);
    const both = folderNodes(folders, ["wildlife", "general"], name, "Not connected");
    expect(both[0]).toMatchObject({ count: 5, hint: "WILDLIFE and GENERAL" });
    expect(both[1]).toMatchObject({ hint: "GENERAL · Not connected", unavailable: true });
    expect(folderNodes(folders, ["wildlife"], name, "x").map((n) => n.key)).toEqual(["d/a"]);
  });
});
