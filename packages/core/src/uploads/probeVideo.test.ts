import { describe, expect, it } from "vitest";
import { parseFfmpegDescription } from "./image.js";

// Sample `ffmpeg -hide_banner -i` output for a 4K clip.
const canonMp4 = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'DM8A6874.mp4':
  Metadata:
    major_brand     : mp42
  Duration: 00:01:38.20, start: 0.000000, bitrate: 121490 kb/s
  Stream #0:0[0x1](eng): Video: h264 (High) (avc1 / 0x31637661), yuvj420p(pc, bt709, progressive), 3840x2160, 121158 kb/s, 29.97 fps
  Stream #0:1[0x2](eng): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 253 kb/s (default)
At least one output file must be specified`;

const iphoneHevc = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'IMG_0001.MOV':
  Duration: 00:00:12.50, start: 0.000000, bitrate: 9000 kb/s
  Stream #0:0[0x1](und): Video: hevc (Main) (hvc1 / 0x31637668), yuv420p(tv, bt709), 1920x1080, 29.97 fps
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo`;

const sony10bit = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'C0001.MP4':
  Duration: 00:00:08.00, start: 0.000000, bitrate: 140000 kb/s
  Stream #0:0[0x1](und): Video: h264 (High 4:2:2 Intra) (avc1 / 0x31637661), yuv422p10le(tv, bt709, progressive), 3840x2160, 139000 kb/s, 25 fps
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp`;

const iphoneHlg = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'IMG_0002.MOV':
  Duration: 00:00:05.00, start: 0.000000, bitrate: 20000 kb/s
  Stream #0:0[0x1](und): Video: hevc (Main 10) (hvc1 / 0x31637668), yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67), 3840x2160, 59.94 fps`;
const sonyPq = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'C0002.MP4':
  Duration: 00:00:04.00, start: 0.000000, bitrate: 100000 kb/s
  Stream #0:0[0x1](und): Video: hevc (Main 4:2:2 10) (hvc1 / 0x31637668), yuv422p10le(tv, bt2020nc/bt2020/smpte2084), 3840x2160, 25 fps`;

describe("parseFfmpegDescription", () => {
  it("spots HLG and PQ clips by their colour tags", () => {
    expect(parseFfmpegDescription(iphoneHlg).hdr).toBe("hlg");
    expect(parseFfmpegDescription(sonyPq).hdr).toBe("pq");
  });
  it("reads duration and treats H.264/AAC in MP4 as playable everywhere", () => {
    expect(parseFfmpegDescription(canonMp4)).toEqual({
      durationSeconds: 98.2,
      isWebSafe: true,
      hdr: null,
      codec: "h264",
    });
  });
  it("flags HEVC for a playable copy", () => {
    expect(parseFfmpegDescription(iphoneHevc)).toEqual({
      durationSeconds: 12.5,
      isWebSafe: false,
      hdr: null,
      codec: "hevc",
    });
  });
  it("flags 10-bit 4:2:2 H.264 for a playable copy, since browsers can't play it", () => {
    expect(parseFfmpegDescription(sony10bit)).toEqual({
      durationSeconds: 8,
      isWebSafe: false,
      hdr: null,
      codec: "h264",
    });
  });
  it("fails on something that isn't a video", () => {
    expect(() => parseFfmpegDescription("notes.txt: Invalid data found when processing input")).toThrow();
  });
});
