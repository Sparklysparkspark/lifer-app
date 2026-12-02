import path from "node:path";
import { describe, expect, it } from "vitest";
import { foldersToAdd } from "./catalog.js";

const n = (p: string) => path.normalize(p);

describe("foldersToAdd", () => {
  it("adds a chosen folder once for every photo in it, else each photo's own folder, nested ones dropped", () => {
    const files = ["/a/Animals/x/1.cr3", "/a/Animals/2.cr3", "/b/c/3.cr3", "/b/c/d/4.cr3", "/b/c d/5.cr3"].map(n);
    expect(foldersToAdd(files, ["/A/animals/"])).toEqual(["/A/animals", "/b/c d", "/b/c"].map(n));
  });
});
