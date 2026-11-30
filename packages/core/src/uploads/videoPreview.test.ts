// Runs the real ffmpeg: a 10-bit source must still get a preview browsers can play (8-bit 4:2:0,
// so H.264 High rather than High 10).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const ffmpeg = createRequire(import.meta.url)("ffmpeg-static") as string;
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "lifer-video-preview-"));
  process.env.APP_DATA_DIR = path.join(dir, "app-data");
  vi.resetModules();
});

afterAll(() => {
  delete process.env.APP_DATA_DIR;
  rmSync(dir, { recursive: true, force: true });
});

function describeVideo(file: string): string {
  try {
    execFileSync(ffmpeg, ["-hide_banner", "-i", file], { stdio: "pipe" });
  } catch (err) {
    return String((err as { stderr: Buffer }).stderr);
  }
  return "";
}

describe("generateVideoDerivatives", () => {
  it("makes an 8-bit H.264 preview from a 10-bit source", async () => {
    const source = path.join(dir, "ten-bit.mp4");
    execFileSync(ffmpeg, [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=320x240:rate=25",
      "-f",
      "lavfi",
      "-i",
      "sine",
      "-t",
      "2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p10le",
      "-c:a",
      "aac",
      source,
    ]);
    expect(describeVideo(source)).toContain("High 10");

    const { generateVideoDerivatives } = await import("./image.js");
    const result = await generateVideoDerivatives(source, "ten-bit");

    expect(result.previewPath).toBeTruthy();
    const preview = describeVideo(result.previewPath!);
    expect(preview).toMatch(/h264 \(High\)/);
    expect(preview).toContain("yuv420p(");
  }, 30_000);

  it("gives a clip shorter than a second a cover", async () => {
    const source = path.join(dir, "short.mp4");
    execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25", "-t", "0.2", source]);
    const { generateVideoDerivatives } = await import("./image.js");
    const result = await generateVideoDerivatives(source, "short");
    expect(result.displayPath).toBeTruthy();
  }, 30_000);
});

describe("isWholeImage", () => {
  it("tells a finished PNG or JPEG from a cut-off one", async () => {
    const { isWholeImage } = await import("./image.js");
    const sharp = (await import("sharp")).default;
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#808080" } })
      .png()
      .toBuffer();
    const jpeg = await sharp(png).jpeg().toBuffer();
    expect(isWholeImage(png)).toBe(true);
    expect(isWholeImage(jpeg)).toBe(true);
    expect(isWholeImage(png.subarray(0, png.length - 4))).toBe(false);
    expect(isWholeImage(Buffer.alloc(0))).toBe(false);
  });
});
