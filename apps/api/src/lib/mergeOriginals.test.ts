import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ExifTool } from "exiftool-vendored";
import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeExiftool } from "../uploads/exif.js";
import { mergeOriginalsFolder } from "./originalsWrite.js";

const writer = new ExifTool();
let root: string;
const jpeg = (color: string) =>
  sharp({ create: { width: 16, height: 16, channels: 3, background: color } })
    .jpeg()
    .toBuffer();

describe("mergeOriginalsFolder", () => {
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "lifer-merge-"));
    for (const side of ["from", "to"]) mkdirSync(path.join(root, side, "Birds"), { recursive: true });
  });
  afterAll(async () => {
    rmSync(root, { recursive: true, force: true });
    await writer.end();
    await closeExiftool();
  });

  it("keeps one copy of the same picture whose tags differ, but a different picture or sidecar arrives with -2", async () => {
    const [osprey, heron] = [await jpeg("#357"), await jpeg("#a52")];
    const at = (side: string, name: string) => path.join(root, side, "Birds", name);
    writeFileSync(at("from", "osprey.jpg"), osprey);
    writeFileSync(at("to", "osprey.jpg"), osprey);
    await writer.write(at("to", "osprey.jpg"), { Keywords: ["Osprey"] } as never, {
      writeArgs: ["-overwrite_original"],
    });
    writeFileSync(at("from", "heron.jpg"), heron);
    writeFileSync(at("to", "heron.jpg"), osprey);
    writeFileSync(at("from", "owl.xmp"), "ours");
    writeFileSync(at("to", "owl.xmp"), "theirs");

    const moved = await mergeOriginalsFolder(path.join(root, "from"), path.join(root, "to"));

    expect(readdirSync(path.join(root, "to", "Birds")).sort()).toEqual([
      "heron-2.jpg",
      "heron.jpg",
      "osprey.jpg",
      "owl-2.xmp",
      "owl.xmp",
    ]);
    expect(moved.get(at("from", "osprey.jpg"))).toBe(at("to", "osprey.jpg"));
  });
});
