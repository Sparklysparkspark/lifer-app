// Derivative generation via sharp/libvips. The app renders from these WebP copies, never from the
// original.
import { copyFile, utimes } from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import sharp, { type Sharp } from "sharp";
import { isRawVideoName } from "./formats.js";
import { hdrToSdr, rawToSdr, type HdrTransfer } from "./hdrToSdr.js";
import { APP_DATA_DIR } from "../config.js";
import { ensureDir } from "../lib/safeFs.js";
import { createLimiter } from "../lib/concurrency.js";
import { imageInput, originalSharpOptions } from "../lib/imageLimits.js";
import { DECODED_FORMATS, sniffPhotoBytes, sniffPhotoFormat } from "./formats.js";
import { decodedJpegBuffer } from "./decodedJpeg.js";

// libvips' cache keeps recently read originals open, which on Windows locks them against edits,
// moves and deletes (and blocks ejecting a card anywhere). Originals are read once per step, so it
// buys little. Process-wide, but each thread that loads sharp turns it back on (inferenceWorker.ts).
sharp.cache(false);

const execFileAsync = promisify(execFile);
// ffmpeg-static is plain CJS but its types declare an ESM default export, so it's loaded with
// require.
const require = createRequire(import.meta.url);
const ffmpegPath = require("ffmpeg-static") as string;

// ffmpeg may read local files through the demuxers of the video types Lifer takes (MP4 family,
// AVCHD's MPEG-TS, MXF, AVI, Matroska) and nothing else: a crafted file can't make it open URLs,
// playlists or other demuxers.
const FFMPEG_INPUT_RESTRICTIONS = [
  "-protocol_whitelist",
  "file,pipe",
  "-format_whitelist",
  "mov,mp4,m4a,3gp,3g2,mj2,mpegts,mxf,avi,matroska,webm",
];
// Recordings come as WAV, FLAC, MP3 or M4A, so the demuxers for them join the video ones.
const AUDIO_INPUT_RESTRICTIONS = [
  "-protocol_whitelist",
  "file,pipe",
  "-format_whitelist",
  "wav,flac,mp3,mov,mp4,m4a,3gp,3g2,mj2",
];
const FRAME_TIMEOUT_MS = 60_000;
const TRANSCODE_TIMEOUT_MS = 15 * 60_000;
// Each ffmpeg process can use several cores and a lot of memory; more than two at once starves the API.
const ffmpegLimit = createLimiter(2);

function runFfmpeg(args: string[], timeout: number): Promise<{ stdout: string; stderr: string }> {
  return ffmpegLimit(() =>
    execFileAsync(ffmpegPath, args, { maxBuffer: 1024 * 1024 * 8, timeout, killSignal: "SIGKILL" }),
  );
}

// A PNG ends with its IEND chunk, a JPEG with its end-of-image marker.
const PNG_END = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const JPEG_END = Buffer.from([0xff, 0xd9]);
export const isWholeImage = (b: Buffer): boolean =>
  b.length > 0 && (b.subarray(-PNG_END.length).equals(PNG_END) || b.subarray(-JPEG_END.length).equals(JPEG_END));

function runFfmpegToBuffer(args: string[], timeout: number): Promise<{ stdout: Buffer; stderr: Buffer }> {
  return ffmpegLimit(() =>
    execFileAsync(ffmpegPath, args, {
      encoding: "buffer",
      maxBuffer: 1024 * 1024 * 64,
      timeout,
      killSignal: "SIGKILL",
    }).catch((err: { code?: unknown; stdout?: unknown; stderr?: unknown }) => {
      // ffmpeg 6 exits with an error on a slightly damaged clip after writing a good frame (a
      // decode_slice_header error in AVCHD). A whole image is still the frame; a timeout isn't.
      if (typeof err.code === "number" && Buffer.isBuffer(err.stdout) && isWholeImage(err.stdout))
        return { stdout: err.stdout, stderr: Buffer.isBuffer(err.stderr) ? err.stderr : Buffer.alloc(0) };
      throw err;
    }),
  );
}

const DISPLAY_WIDTH = 2560;
const THUMB_WIDTH = 400;
// Grid tiles on a high-density screen; see photos/routes.ts mediumDerivative.
const MEDIUM_WIDTH = 1024;
// Reference photos aren't zoomed into like your own, so 1200 px is sharp enough and saves storage.
const REFERENCE_DISPLAY_WIDTH = 1200;
const REFERENCE_THUMB_WIDTH = 400;

export interface DerivativePaths {
  displayPath: string;
  thumbPath: string;
  /** Auto-oriented (EXIF-rotated) dimensions, so a masonry tile is sized before the image loads
   *  (MasonryGrid.tsx). */
  width: number | null;
  height: number | null;
}

/** What sharp should open for a photo: the file or bytes themselves, or for a DECODED_FORMATS
 *  photo an upright sRGB JPEG made from it. */
async function decodableImage(image: Buffer | string): Promise<Buffer | string> {
  const format = typeof image === "string" ? await sniffPhotoFormat(image) : sniffPhotoBytes(image.subarray(0, 64));
  return format && DECODED_FORMATS.has(format) ? decodedJpegBuffer(format, image) : imageInput(image);
}

// Under APP_DATA_DIR, not DATA_DIR: these are regenerable caches, not part of the portable library.
export async function generateDerivatives(image: Buffer | string, photoId: string): Promise<DerivativePaths> {
  const displayDir = path.join(APP_DATA_DIR, "display");
  const thumbDir = path.join(APP_DATA_DIR, "thumb");
  await ensureDir(displayDir);
  await ensureDir(thumbDir);

  const displayPath = path.join(displayDir, `${photoId}.webp`);
  const thumbPath = path.join(thumbDir, `${photoId}.webp`);

  // Decoded once, then encoded to each size in parallel. WebP effort 2 trades slightly bigger
  // files for speed. The 1,024 px grid copy is made here so a new photo never waits for one.
  const decoded = await sharp(await decodableImage(image), originalSharpOptions())
    .rotate()
    .resize({ width: DISPLAY_WIDTH, withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const fromDecoded = () => sharp(decoded.data, { raw: decoded.info });
  const mediumDir = path.join(APP_DATA_DIR, "medium");
  await ensureDir(mediumDir);
  // The output info (not the source's metadata) has the real, EXIF-rotated dimensions, which is
  // what a masonry tile needs for its aspect ratio.
  const [displayInfo] = await Promise.all([
    fromDecoded().webp({ quality: 85, effort: 2 }).toFile(displayPath),
    fromDecoded()
      .resize({ width: MEDIUM_WIDTH, withoutEnlargement: true })
      .webp({ quality: 80, effort: 2 })
      .toFile(path.join(mediumDir, `${photoId}.webp`)),
    fromDecoded()
      .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
      .webp({ quality: 80, effort: 2 })
      .toFile(thumbPath),
  ]);
  // Written in parallel, the medium copy can land a moment before the display image, which would
  // make photos/routes.ts think it's out of date and remake it.
  const now = new Date();
  await utimes(path.join(mediumDir, `${photoId}.webp`), now, now);

  return { displayPath, thumbPath, width: displayInfo.width ?? null, height: displayInfo.height ?? null };
}

export interface VideoDerivativePaths extends DerivativePaths {
  durationSeconds: number | null;
  /** A playback copy, only when the original isn't H.264/AAC in MP4. Null means the original is
   *  served directly. */
  previewPath: string | null;
}

// H.264/AAC in MP4 is the one format every platform's webview plays, so anything else gets a
// transcoded playback copy next to the untouched original.
// Read from "ffmpeg -i" rather than ffprobe: ffprobe-static's Apple Silicon build is an Intel binary.
export async function probeVideo(filePath: string): Promise<VideoDescription> {
  if (!ffmpegPath) throw new Error("ffmpeg binary not found: reinstall dependencies");
  // With no output file ffmpeg exits with an error after printing the description; that's expected.
  const stderr = await runFfmpeg(["-hide_banner", ...FFMPEG_INPUT_RESTRICTIONS, "-i", filePath], FRAME_TIMEOUT_MS).then(
    (r) => String(r.stderr),
    (err: { stderr?: string | Buffer }) => String(err.stderr ?? ""),
  );
  return parseFfmpegDescription(stderr);
}

export interface VideoDescription {
  durationSeconds: number | null;
  isWebSafe: boolean;
  /** An HDR clip's transfer, whose frames are tone mapped to SDR before anything reads them. */
  hdr: HdrTransfer | null;
  /** The video codec as ffmpeg names it, e.g. "prores_raw". */
  codec: string | null;
}

/** Duration, playback safety and HDR from `ffmpeg -i` output. Exported for tests. */
export function parseFfmpegDescription(text: string): VideoDescription {
  const input = /^Input #0, ([^,\n]+(?:,[^,\n]+)*), from /m.exec(text);
  if (!input) throw new Error("ffmpeg couldn't read this video");
  const formats = input[1].split(",").map((f) => f.trim());
  const duration = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
  const durationSeconds = duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : null;
  const videoStream = /Stream #\d+:\d+[^:]*: Video: ([^\n]*)/.exec(text)?.[1] ?? "";
  const videoCodec = /^(\w+)/.exec(videoStream)?.[1] ?? null;
  // 10-bit or 4:2:2 H.264 (some cameras' "10-bit" modes) is still h264 but won't play in a
  // browser, so only 8-bit 4:2:0 counts.
  const pixelFormat = /, (yuvj?4\d\dp\w*|yuv\w+|nv\w+|gray\w*)[(,]/.exec(videoStream)?.[1] ?? null;
  const audioCodec = /Stream #\d+:\d+[^:]*: Audio: (\w+)/.exec(text)?.[1] ?? null;
  const isWebSafe =
    formats.includes("mp4") &&
    videoCodec === "h264" &&
    (pixelFormat === "yuv420p" || pixelFormat === "yuvj420p") &&
    (audioCodec === null || audioCodec === "aac");
  return {
    durationSeconds:
      durationSeconds && Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : null,
    isWebSafe,
    // The stream's colour tags, e.g. "yuv420p10le(tv, bt2020nc/bt2020/smpte2084)".
    hdr: /smpte2084/.test(videoStream) ? "pq" : /arib-std-b67/.test(videoStream) ? "hlg" : null,
    codec: videoCodec,
  };
}

export interface AudioDerivativePaths extends DerivativePaths {
  durationSeconds: number | null;
}

/** Duration from `ffmpeg -i` output, or null when it can't be read. Exported for tests. */
export function parseAudioDuration(text: string): number | null {
  if (!/^Input #0, /m.test(text)) throw new Error("ffmpeg couldn't read this recording");
  const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
  const seconds = d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

// A recording's picture is its waveform, sized and saved like a photo's display and thumb images,
// so every grid and viewer that shows photos shows it without a special case.
export async function generateAudioDerivatives(filePath: string, photoId: string): Promise<AudioDerivativePaths> {
  if (!ffmpegPath) throw new Error("ffmpeg binary not found: reinstall dependencies");
  const displayDir = path.join(APP_DATA_DIR, "display");
  const thumbDir = path.join(APP_DATA_DIR, "thumb");
  await ensureDir(displayDir);
  await ensureDir(thumbDir);

  // With no output file ffmpeg exits with an error after printing the description; that's expected.
  const description = await runFfmpeg(
    ["-hide_banner", ...AUDIO_INPUT_RESTRICTIONS, "-i", filePath],
    FRAME_TIMEOUT_MS,
  ).then(
    (r) => String(r.stderr),
    (err: { stderr?: string | Buffer }) => String(err.stderr ?? ""),
  );
  const durationSeconds = parseAudioDuration(description);

  const { stdout: wavePng } = await runFfmpegToBuffer(
    [
      "-y",
      ...AUDIO_INPUT_RESTRICTIONS,
      "-i",
      filePath,
      "-filter_complex",
      "aformat=channel_layouts=mono,showwavespic=s=1600x900:colors=0x4f6b57",
      "-frames:v",
      "1",
      "-f",
      "image2pipe",
      "-vcodec",
      "png",
      "-",
    ],
    TRANSCODE_TIMEOUT_MS,
  );

  const displayPath = path.join(displayDir, `${photoId}.webp`);
  const thumbPath = path.join(thumbDir, `${photoId}.webp`);
  // The waveform is transparent; the cream background keeps it readable in light and dark.
  const image = sharp(wavePng).flatten({ background: "#f4efe3" });
  const displayInfo = await image
    .clone()
    .resize({ width: DISPLAY_WIDTH, withoutEnlargement: true })
    .webp({ quality: 85 })
    .toFile(displayPath);
  await image.clone().resize({ width: THUMB_WIDTH, withoutEnlargement: true }).webp({ quality: 80 }).toFile(thumbPath);
  return {
    displayPath,
    thumbPath,
    width: displayInfo.width ?? null,
    height: displayInfo.height ?? null,
    durationSeconds,
  };
}

/** How a clip's frames reach SDR: an HDR transfer, "raw" for ProRes RAW's linear camera RGB, or
 *  null for frames ffmpeg hands over ready to use. */
export type ToneMap = HdrTransfer | "raw";
export const toneMapOf = (video: VideoDescription): ToneMap | null =>
  video.codec === "prores_raw" ? "raw" : video.hdr;

// No -ss for the first frame: ffmpeg 8 returns nothing for any seek on some short MXF clips
// (a Sony XDCAM one), even -ss 0, while reading from the start works.
const seekTo = (atSeconds: number): string[] => (atSeconds > 0 ? ["-ss", String(atSeconds)] : []);

/** A frame at a timestamp, tone mapped to 8-bit sRGB. ffmpeg's build has no zscale or tonemap, so
 *  it hands over 16-bit RGB (a PNG, which carries the upright size) and hdrToSdr or rawToSdr does
 *  the rest. */
async function toneMappedFrame(filePath: string, atSeconds: number, tone: ToneMap): Promise<Sharp> {
  const { stdout } = await runFfmpegToBuffer(
    [
      "-y",
      ...seekTo(atSeconds),
      ...FFMPEG_INPUT_RESTRICTIONS,
      "-i",
      filePath,
      "-frames:v",
      "1",
      "-vf",
      tone === "raw" ? "format=rgb48be" : "scale=in_color_matrix=bt2020,format=rgb48be",
      "-f",
      "image2pipe",
      "-vcodec",
      "png",
      "-",
    ],
    FRAME_TIMEOUT_MS,
  );
  const { data, info } = await sharp(stdout)
    .removeAlpha()
    .toColourspace("rgb16")
    .raw({ depth: "ushort" })
    .toBuffer({ resolveWithObject: true });
  const px = new Uint16Array(data.buffer, data.byteOffset, data.length / 2);
  const sdr = tone === "raw" ? rawToSdr(px) : hdrToSdr(px, tone);
  return sharp(sdr, { raw: { width: info.width, height: info.height, channels: 3 } });
}

/** One JPEG frame at a timestamp. Not resized. Suggestions take the default quality (the model
 *  resizes anyway); a saved frame asks for the best the encoder offers. Pass toneMapOf(probeVideo)
 *  for an HDR or ProRes RAW clip. */
export async function extractVideoFrame(
  filePath: string,
  atSeconds: number,
  bestQuality = false,
  tone: ToneMap | null = null,
): Promise<Buffer> {
  if (!ffmpegPath) throw new Error("ffmpeg binary not found: reinstall dependencies");
  if (tone)
    return (await toneMappedFrame(filePath, atSeconds, tone)).jpeg({ quality: bestQuality ? 98 : 90 }).toBuffer();
  const { stdout } = await runFfmpegToBuffer(
    [
      "-y",
      ...seekTo(atSeconds),
      ...FFMPEG_INPUT_RESTRICTIONS,
      "-i",
      filePath,
      "-frames:v",
      "1",
      ...(bestQuality ? ["-q:v", "1"] : []),
      "-f",
      "image2pipe",
      "-vcodec",
      "mjpeg",
      "-",
    ],
    FRAME_TIMEOUT_MS,
  );
  return stdout;
}

// Poster frame about 1 s in (the first is often still black); an HDR clip's is tone mapped like its
// suggestion frames (toneMappedFrame).
async function posterPng(filePath: string, atSeconds: number): Promise<Buffer> {
  const { stdout } = await runFfmpegToBuffer(
    [
      "-y",
      ...seekTo(atSeconds),
      ...FFMPEG_INPUT_RESTRICTIONS,
      "-i",
      filePath,
      "-frames:v",
      "1",
      "-f",
      "image2pipe",
      "-vcodec",
      "png",
      "-",
    ],
    FRAME_TIMEOUT_MS,
  );
  return stdout;
}

// A proxy that plays as it is still becomes the preview, copied, so the RAW clip has something to play.
async function withPreview(
  derivatives: VideoDerivativePaths,
  proxyPath: string,
  photoId: string,
): Promise<VideoDerivativePaths> {
  if (derivatives.previewPath) return derivatives;
  const previewDir = path.join(APP_DATA_DIR, "video-preview");
  await ensureDir(previewDir);
  const previewPath = path.join(previewDir, `${photoId}.mp4`);
  await copyFile(proxyPath, previewPath);
  return { ...derivatives, previewPath };
}

// A plain dark 16:9 picture for a video whose frames can't be read, as display and thumb.
async function placeholderVideoDerivatives(
  displayDir: string,
  thumbDir: string,
  photoId: string,
  durationSeconds: number | null,
): Promise<VideoDerivativePaths> {
  const displayPath = path.join(displayDir, `${photoId}.webp`);
  const thumbPath = path.join(thumbDir, `${photoId}.webp`);
  const blank = (width: number) =>
    sharp({ create: { width, height: Math.round((width * 9) / 16), channels: 3, background: "#2b2b2b" } }).webp();
  await Promise.all([blank(DISPLAY_WIDTH).toFile(displayPath), blank(THUMB_WIDTH).toFile(thumbPath)]);
  return {
    displayPath,
    thumbPath,
    width: DISPLAY_WIDTH,
    height: Math.round((DISPLAY_WIDTH * 9) / 16),
    durationSeconds,
    previewPath: null,
  };
}

// Under APP_DATA_DIR like the image derivatives: the poster and preview can be rebuilt from the
// original. `viewedThrough` is a RAW clip's proxy: the frames come from it and it always becomes the
// playable copy, since the RAW itself plays nowhere.
export async function generateVideoDerivatives(
  filePath: string,
  photoId: string,
  viewedThrough: string | null = null,
): Promise<VideoDerivativePaths> {
  if (viewedThrough) return withPreview(await generateVideoDerivatives(viewedThrough, photoId), viewedThrough, photoId);
  // Null only when ffmpeg-static's install failed to fetch a binary: a real installation problem.
  if (!ffmpegPath) throw new Error("ffmpeg binary not found: reinstall dependencies");
  const displayDir = path.join(APP_DATA_DIR, "display");
  const thumbDir = path.join(APP_DATA_DIR, "thumb");
  const previewDir = path.join(APP_DATA_DIR, "video-preview");
  await ensureDir(displayDir);
  await ensureDir(thumbDir);

  // Cinema RAW no open decoder reads keeps a placeholder picture and plays nowhere.
  if (isRawVideoName(filePath)) return placeholderVideoDerivatives(displayDir, thumbDir, photoId, null);
  const video = await probeVideo(filePath);
  const { durationSeconds, isWebSafe } = video;
  const tone = toneMapOf(video);
  // ProRes RAW decodes only with ffmpeg 8 (the Mac app's); elsewhere it's a placeholder too.
  let image: Sharp;
  try {
    // A clip under 2 s may have no frame at 1 s (or at its middle), so its first frame instead.
    const at = durationSeconds != null && durationSeconds < 2 ? 0 : 1;
    image = tone ? await toneMappedFrame(filePath, at, tone) : sharp(await posterPng(filePath, at)).rotate();
  } catch (err) {
    if (video.codec !== "prores_raw") throw err;
    return placeholderVideoDerivatives(displayDir, thumbDir, photoId, durationSeconds);
  }

  const displayPath = path.join(displayDir, `${photoId}.webp`);
  const thumbPath = path.join(thumbDir, `${photoId}.webp`);
  const displayInfo = await image
    .clone()
    .resize({ width: DISPLAY_WIDTH, withoutEnlargement: true })
    .webp({ quality: 85 })
    .toFile(displayPath);
  await image.clone().resize({ width: THUMB_WIDTH, withoutEnlargement: true }).webp({ quality: 80 }).toFile(thumbPath);

  let previewPath: string | null = null;
  if (!isWebSafe) {
    await ensureDir(previewDir);
    previewPath = path.join(previewDir, `${photoId}.mp4`);
    await runFfmpeg(
      [
        "-y",
        ...FFMPEG_INPUT_RESTRICTIONS,
        "-i",
        filePath,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        // 8-bit 4:2:0, the only H.264 browsers and the desktop webview play. Without it a 10-bit
        // source (iPhone HDR, ProRes) gives a High 10 preview that won't play.
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
        previewPath,
      ],
      TRANSCODE_TIMEOUT_MS,
    );
  }

  return {
    displayPath,
    thumbPath,
    width: displayInfo.width ?? null,
    height: displayInfo.height ?? null,
    durationSeconds,
    previewPath,
  };
}

/** A species card's video loop: square, silent, small enough for hundreds on one page. */
export const COVER_CLIP_SIDE = 480;

export interface CoverClipRange {
  start: number;
  end: number;
  /** Percent of the upright width, as card crops are; null is the centred square. */
  crop: { x: number; y: number; size: number } | null;
  /** Keep the audio (the species page can play it on a tap); off leaves no audio track at all. */
  sound?: boolean;
}

/** ffmpeg's arguments for a cover loop. Exported for tests. */
export function coverClipArgs(
  input: string,
  output: string,
  { start, end, crop, sound = false }: CoverClipRange,
): string[] {
  // iw and ih are the upright size here: ffmpeg rotates a phone's portrait clip before the filters.
  const square = crop
    ? `crop=w='min(iw*${crop.size}/100,ih)':h='min(iw*${crop.size}/100,ih)':x='min(iw*${crop.x}/100,iw-ow)':y='min(iw*${crop.y}/100,ih-oh)'`
    : "crop='min(iw,ih)':'min(iw,ih)'";
  return [
    "-y",
    // Before -i: a fast seek, so a frame 9 minutes into a 4K clip doesn't decode everything before it.
    ...seekTo(start),
    "-t",
    String(Math.max(0.1, end - start)),
    ...FFMPEG_INPUT_RESTRICTIONS,
    "-i",
    input,
    ...(sound ? ["-c:a", "aac", "-b:a", "96k", "-ac", "2"] : ["-an"]),
    "-sn",
    "-dn",
    "-vf",
    `${square},scale=${COVER_CLIP_SIDE}:${COVER_CLIP_SIDE}:flags=bicubic`,
    // Square pixels, without the setsar filter Lifer's own FFmpeg builds leave out.
    "-aspect",
    "1:1",
    "-fpsmax",
    "30",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "28",
    "-maxrate",
    "800k",
    "-bufsize",
    "1600k",
    "-pix_fmt",
    "yuv420p",
    "-profile:v",
    "main",
    "-movflags",
    "+faststart",
    "-f",
    "mp4",
    output,
  ];
}

/** Renders a cover loop and its poster (the loop's first frame, WebP like every derivative). */
export async function renderCoverClip(
  input: string,
  mp4: string,
  poster: string,
  range: CoverClipRange,
): Promise<void> {
  if (!ffmpegPath) throw new Error("ffmpeg binary not found: reinstall dependencies");
  await ensureDir(path.dirname(mp4));
  // shortcut: an HDR clip loops without tone mapping (slightly flat), as the playback preview does.
  await runFfmpeg(coverClipArgs(input, mp4, range), TRANSCODE_TIMEOUT_MS);
  await sharp(await extractVideoFrame(mp4, 0, true))
    .webp({ quality: 82 })
    .toFile(poster);
}

// The shared species-reference cache, keyed by species or gallery-photo id. Width-only resize: the
// crop is stored as data (reference_focal_x/y) and applied at render time.
export async function generateReferenceDerivatives(
  buffer: Buffer,
  key: string,
): Promise<{ displayPath: string; thumbPath: string }> {
  const displayDir = path.join(APP_DATA_DIR, "reference-display");
  const thumbDir = path.join(APP_DATA_DIR, "reference-thumb");
  await ensureDir(displayDir);
  await ensureDir(thumbDir);

  const displayPath = path.join(displayDir, `${key}.webp`);
  const thumbPath = path.join(thumbDir, `${key}.webp`);

  const image = sharp(buffer).rotate();

  await image
    .clone()
    .resize({ width: REFERENCE_DISPLAY_WIDTH, withoutEnlargement: true })
    .webp({ quality: 82 })
    .toFile(displayPath);

  await image
    .clone()
    .resize({ width: REFERENCE_THUMB_WIDTH, withoutEnlargement: true })
    .webp({ quality: 78 })
    .toFile(thumbPath);

  return { displayPath, thumbPath };
}
