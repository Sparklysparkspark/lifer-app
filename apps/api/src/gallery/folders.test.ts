import { promises as fs, type Stats } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { buildFolderTree, parentDir, rootConnected } from "./folders.js";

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

describe("rootConnected", () => {
  it("shares one check per root while it runs, then checks afresh", async () => {
    let answer!: (s: Stats) => void;
    const stat = vi
      .spyOn(fs, "stat")
      .mockImplementation(() => new Promise((r) => (answer = r as (s: Stats) => void)) as never);
    const first = rootConnected("/Volumes/Slow Share");
    const second = rootConnected("/Volumes/Slow Share");
    expect(stat).toHaveBeenCalledTimes(1);
    answer({ isDirectory: () => true } as Stats);
    expect(await Promise.all([first, second])).toEqual([true, true]);
    const third = rootConnected("/Volumes/Slow Share");
    expect(stat).toHaveBeenCalledTimes(2);
    answer({ isDirectory: () => false } as Stats);
    expect(await third).toBe(false);
    stat.mockRestore();
  });
});
