import { describe, expect, it } from "vitest";
import { outermostFolders } from "./folderPaths.js";

describe("outermostFolders", () => {
  it("drops repeats and folders inside another chosen folder", () => {
    expect(outermostFolders(["/a/b/c", "/a/b", "/x", "/a/b/", "/a/bc", "/x"])).toEqual(["/a/b", "/x", "/a/bc"]);
    expect(outermostFolders(["D:\\Photos\\2024", "D:\\Photos"])).toEqual(["D:\\Photos"]);
  });
});
