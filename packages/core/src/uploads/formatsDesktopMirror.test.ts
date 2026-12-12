// The desktop opens files with the system default only for media Lifer handles; its list is a copy
// of this one in Rust (apps/desktop/src-tauri/src/editors.rs) and must change with it.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ACCEPTED_PHOTO_EXTENSIONS, ACCEPTED_VIDEO_EXTENSIONS, VENDOR_RAW_EXTENSIONS } from "./formats.js";

describe("desktop media list", () => {
  it("matches the formats Lifer accepts, plus .xmp", () => {
    const rust = readFileSync(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../apps/desktop/src-tauri/src/editors.rs"),
      "utf8",
    );
    const list = /const MEDIA_EXTENSIONS: &\[&str\] = &\[([^\]]*)\]/.exec(rust)?.[1] ?? "";
    const desktop = [...list.matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1]).sort();
    const accepted = [...ACCEPTED_PHOTO_EXTENSIONS, ...ACCEPTED_VIDEO_EXTENSIONS, ...VENDOR_RAW_EXTENSIONS, ".xmp"]
      .map((e) => e.replace(/^\./, "").toLowerCase())
      .filter((e, i, all) => all.indexOf(e) === i)
      .sort();
    expect(desktop).toEqual(accepted);
  });
});
