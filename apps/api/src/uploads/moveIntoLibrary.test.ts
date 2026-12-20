// moveIntoLibrary on Windows-shaped failures: exFAT refuses hard links (EISDIR), and an antivirus
// scan can hold the upload copy so it can't be deleted right after linking.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fail = vi.hoisted(() => ({
  link: null as string | null,
  unlink: null as string | null,
  removeOriginal: null as string | null,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const failing =
    (name: "link" | "unlink", fn: (...a: never[]) => Promise<void>) =>
    async (...args: never[]) => {
      const code = fail[name];
      if (code) throw Object.assign(new Error(code), { code });
      return fn(...args);
    };
  return { ...real, default: real, link: failing("link", real.link), unlink: failing("unlink", real.unlink) };
});

vi.mock("../lib/originalsWrite.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/originalsWrite.js")>();
  return {
    ...real,
    removeOriginal: async (file: string) => {
      if (fail.removeOriginal) throw Object.assign(new Error(fail.removeOriginal), { code: fail.removeOriginal });
      return real.removeOriginal(file);
    },
  };
});

const { moveIntoLibrary } = await import("./common.js");

describe("moveIntoLibrary", () => {
  let dir: string;
  let source: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "lifer-move-"));
    source = path.join(dir, "upload.jpg");
    writeFileSync(source, "photo bytes");
  });
  afterEach(() => {
    fail.link = null;
    fail.unlink = null;
    fail.removeOriginal = null;
    rmSync(dir, { recursive: true, force: true });
  });

  it("copies when the drive can't hard link (exFAT on Windows reports EISDIR)", async () => {
    fail.link = "EISDIR";
    const placed = await moveIntoLibrary(source, path.join(dir, "lib"), "IMG_1.jpg");
    expect(path.basename(placed)).toBe("IMG_1.jpg");
    expect(readFileSync(placed, "utf8")).toBe("photo bytes");
  });

  it("keeps the first name when the upload copy can't be deleted after linking", async () => {
    fail.unlink = "EPERM";
    const lib = path.join(dir, "lib");
    const placed = await moveIntoLibrary(source, lib, "IMG_1.jpg");
    expect(path.basename(placed)).toBe("IMG_1.jpg");
    expect(readdirSync(lib)).toEqual(["IMG_1.jpg"]);
  });

  it("keeps the library copy when the source on another drive can't be removed", async () => {
    fail.link = "EXDEV";
    fail.removeOriginal = "EBUSY";
    const lib = path.join(dir, "lib");
    const placed = await moveIntoLibrary(source, lib, "IMG_1.jpg");
    expect(path.basename(placed)).toBe("IMG_1.jpg");
    expect(readFileSync(placed, "utf8")).toBe("photo bytes");
    expect(readFileSync(source, "utf8")).toBe("photo bytes");
  });
});
