import path from "node:path";
import { describe, expect, it } from "vitest";
import { foldersToAdd, relocate, unrelocate } from "./catalog.js";

const n = (p: string) => path.normalize(p);

describe("foldersToAdd", () => {
  it("adds a chosen folder once for every photo in it, else each photo's own folder, nested ones dropped", () => {
    const files = ["/a/Animals/x/1.cr3", "/a/Animals/2.cr3", "/b/c/3.cr3", "/b/c/d/4.cr3", "/b/c d/5.cr3"].map(n);
    expect(foldersToAdd(files, ["/A/animals/"])).toEqual(["/A/animals", "/b/c d", "/b/c"].map(n));
  });

  it("stays fast on a chosen folder with a long run of separators", () => {
    const hostile = "/a" + "\\".repeat(100_000) + "x";
    const started = performance.now();
    foldersToAdd(["/a/1.cr3"], [hostile, "/b///"]);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("relocate", () => {
  it("swaps a moved folder for where it is now, a Windows drive's on a Mac too, and leaves others be", () => {
    const moved = { "E:/Lifer Test Catalog": "/Users/me/Downloads/Lifer Test Catalog" };
    expect(relocate(moved, "E:/Lifer Test Catalog/Photos/_5II6270.CR3")).toBe(
      path.join("/Users/me/Downloads/Lifer Test Catalog", "Photos", "_5II6270.CR3"),
    );
    expect(relocate(moved, "e:\\lifer test catalog\\Photos")).toBe(
      path.join("/Users/me/Downloads/Lifer Test Catalog", "Photos"),
    );
    expect(relocate(moved, "E:/Lifer Test Catalog 2/x.CR3")).toBe("E:/Lifer Test Catalog 2/x.CR3");
  });

  it("uses the innermost moved folder, and turns round to the catalogue's own folder", () => {
    const moved = { "E:/Photos/": "/Volumes/A", "E:/Photos/2024/": "/Volumes/B/2024" };
    expect(relocate(moved, "E:/Photos/2024/x.CR3")).toBe(path.join("/Volumes/B/2024", "x.CR3"));
    expect(relocate(moved, "E:/Photos/2023/x.CR3")).toBe(path.join("/Volumes/A", "2023", "x.CR3"));
    // The found folder itself is its catalogue folder, so Find folder replaces that entry.
    expect(unrelocate(moved, "/Volumes/A")).toBe("E:/Photos/");
    expect(unrelocate(moved, "/Volumes/B/2024/birds")).toBe("E:/Photos/2024/birds");
    expect(unrelocate(moved, "/Volumes/C")).toBe("/Volumes/C");
  });
});
