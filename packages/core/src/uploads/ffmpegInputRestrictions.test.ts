import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { extractVideoFrame, probeVideo } from "./image.js";

const ffmpegPath = createRequire(import.meta.url)("ffmpeg-static") as string;
const dir = mkdtempSync(path.join(os.tmpdir(), "lifer-ffmpeg-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function makeClip(name: string): string {
  const out = path.join(dir, name);
  execFileSync(ffmpegPath, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc=duration=2:size=64x64:rate=10",
    "-c:v",
    "mpeg4",
    out,
  ]);
  return out;
}

describe("ffmpeg input restrictions", () => {
  it("still reads an MP4 clip", async () => {
    const clip = makeClip("ok.mp4");
    const probe = await probeVideo(clip);
    expect(probe.durationSeconds).toBeGreaterThan(1);
    const frame = await extractVideoFrame(clip, 1);
    expect(frame.subarray(0, 2).toString("hex")).toBe("ffd8");
  });

  it("reads the other video containers Lifer takes", async () => {
    for (const name of ["ok.mts", "ok.avi", "ok.mkv"]) {
      const probe = await probeVideo(makeClip(name));
      expect(probe.durationSeconds, name).toBeGreaterThan(1);
    }
  });

  it("tone maps an HDR clip's frame to SDR", async () => {
    const out = path.join(dir, "hdr.mkv");
    execFileSync(ffmpegPath, [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=2:size=64x64:rate=10",
      // FFmpeg 8 drops the output's colour options unless the frames carry them too.
      "-vf",
      "setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc",
      "-c:v",
      "ffv1",
      "-pix_fmt",
      "yuv420p10le",
      "-color_primaries",
      "bt2020",
      "-color_trc",
      "smpte2084",
      "-colorspace",
      "bt2020nc",
      out,
    ]);
    const probe = await probeVideo(out);
    expect(probe.hdr).toBe("pq");
    const frame = await extractVideoFrame(out, 1, false, probe.hdr);
    expect(frame.subarray(0, 2).toString("hex")).toBe("ffd8");
  });

  it("refuses a container Lifer doesn't take, even named .mp4", async () => {
    const nut = makeClip("real.nut");
    const disguised = path.join(dir, "disguised.mp4");
    execFileSync("cp", [nut, disguised]);
    await expect(probeVideo(disguised)).rejects.toThrow();
  });
});
