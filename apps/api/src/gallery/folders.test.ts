import { describe, expect, it } from "vitest";
import { buildFolderTree, parentDir } from "./folders.js";

describe("buildFolderTree", () => {
  it("reads Windows paths and counts a photo once per folder however many files it has there", () => {
    expect(parentDir("C:\\Photos\\a.jpg")).toBe("C:\\Photos");
    expect(parentDir("C:")).toBeNull();
    const tree = buildFolderTree([
      { mode: "general", files: ["C:\\Photos\\Trip\\a.jpg", "C:\\Photos\\Trip\\RAW\\a.cr3"] },
      { mode: "wildlife", files: ["C:\\Photos\\Birds\\b.jpg"] },
    ]);
    expect(tree).toEqual([
      { key: "C:\\Photos", parent: null, name: "C:\\Photos", counts: { general: 1, wildlife: 1 } },
      { key: "C:\\Photos\\Birds", parent: "C:\\Photos", name: "Birds", counts: { wildlife: 1 } },
      { key: "C:\\Photos\\Trip", parent: "C:\\Photos", name: "Trip", counts: { general: 1 } },
      { key: "C:\\Photos\\Trip\\RAW", parent: "C:\\Photos\\Trip", name: "RAW", counts: { general: 1 } },
    ]);
  });
});
