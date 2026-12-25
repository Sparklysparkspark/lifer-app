// The copy a destination gets: the shown file, copied to a temp folder, with what Lifer writes into
// its own files (captureWriteData) embedded, and a sensitive species' location removed when the
// destination hides it. The library's file is never touched. Rendering one moment twice gives the
// same bytes, so a SHA-1 found at the destination means "already there".
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import type { XmpSidecarData } from "../uploads/exif.js";
import { stripPreciseLocation, writeCaptureMetadata } from "../uploads/exif.js";
import { captureWriteData } from "../uploads/xmpSidecarSync.js";
import type { FileWriteSettings } from "../uploads/sidecarNames.js";
import { uploadTempDir } from "../lib/uploadWorkDir.js";
import type { StripPlan } from "../albums/export.js";

export interface MomentMetadata {
  data: XmpSidecarData | null;
  strip: StripPlan | null;
  /** SHA-1 of what's written, so a change resends the moment and nothing else does. */
  hash: string;
}

const sortedKeys = (_key: string, value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : value;

const sha1 = (text: string) => createHash("sha1").update(text).digest("hex");

export async function momentMetadata(
  userId: string,
  captureId: string,
  settings: FileWriteSettings,
  strip: StripPlan | null,
): Promise<MomentMetadata> {
  const write = await captureWriteData(userId, captureId, {
    linked: true,
    smartTags: settings.smartTags,
    // The copy carries Lifer's location, including one set in Lifer rather than by the camera.
    replaceGps: true,
  });
  const data = write?.data ?? null;
  return { data, strip, hash: sha1(JSON.stringify({ data, strip }, sortedKeys)) };
}

export async function fileSha1(file: string): Promise<string> {
  const hash = createHash("sha1");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export interface Rendered {
  file: string;
  sha1: string;
  dispose(): Promise<void>;
}

/** Renders `source` into a fresh temp folder; `dispose` removes it. */
export async function renderMoment(
  source: string,
  meta: MomentMetadata,
  settings: FileWriteSettings,
): Promise<Rendered> {
  await mkdir(uploadTempDir(), { recursive: true });
  const dir = await mkdtemp(path.join(uploadTempDir(), "publish-"));
  const dispose = () => rm(dir, { recursive: true, force: true });
  try {
    const file = path.join(dir, path.basename(source));
    await copyFile(source, file);
    // Embedded in the copy even when the library keeps sidecars: the copy travels alone.
    if (meta.data) await writeCaptureMetadata(file, meta.data, { ...settings, insideFiles: true });
    if (meta.strip) {
      // A format that can't hold metadata got a sidecar instead, which carries the location too.
      const sidecars = (await readdir(dir)).filter((f) => f.toLowerCase().endsWith(".xmp"));
      for (const f of [file, ...sidecars.map((s) => path.join(dir, s))]) await stripPreciseLocation(f, meta.strip);
    }
    return { file, sha1: await fileSha1(file), dispose };
  } catch (err) {
    await dispose();
    throw err;
  }
}

/** A lasting copy of `file` (SHA-1 `sha1`) in `dir`, reused when a whole one is already there. */
export async function keepCopy(file: string, dir: string, sha1: string): Promise<string> {
  const target = path.join(dir, path.basename(file));
  if ((await fileSha1(target).catch(() => null)) === sha1) return target;
  await mkdir(dir, { recursive: true });
  // Only a copy cut short before it was used can be there, so it's replaced whole.
  const partial = `${target}.partial`;
  await copyFile(file, partial);
  await rename(partial, target);
  return target;
}

/** Removes a folder of copies `keepCopy` made. */
export async function removeKept(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}
