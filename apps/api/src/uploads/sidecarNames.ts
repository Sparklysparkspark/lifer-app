// Where Lifer's XMP sidecars go, by the user's file writing settings (settings/fileWriteSettings.ts).
// Two naming conventions exist: "IMG_0001.xmp" (Lightroom, Bridge, Camera Raw) and
// "IMG_0001.CR3.xmp" (digiKam, Capture One, darktable). Lifer reads both (exif.ts findSidecarPath).
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

export type SidecarNames = "stem" | "full" | "both";

export interface FileWriteSettings {
  /** RAW and video sidecar names. */
  sidecarNames: SidecarNames;
  /** Keywords go inside JPEG, TIFF, PNG, DNG, WebP, HEIC, AVIF, JP2 and JXL files; off writes a sidecar instead. */
  insideFiles: boolean;
  /** Linked (not managed) files get a sidecar too, never an in-file write. */
  linkedFolders: boolean;
  /** Accepted smart tags go into files too (smart tags plan, decision 3). Off until ST-6 ships the switch. */
  smartTags: boolean;
}

export const DEFAULT_FILE_WRITE: FileWriteSettings = {
  sidecarNames: "stem",
  insideFiles: true,
  linkedFolders: false,
  smartTags: false,
};

export const stemSidecar = (file: string) =>
  path.join(path.dirname(file), `${path.basename(file, path.extname(file))}.xmp`);
export const fullSidecar = (file: string) => `${file}.xmp`;

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

// Folder listings for findOnDisk, kept briefly so one photo's few lookups list its folder once.
const LISTING_TTL_MS = 2000;
const listings = new Map<string, { at: number; names: Promise<string[]> }>();

/** `p` as it's named on disk, matching the name in any case, or null when there's none. Linux
 *  names are case-sensitive and Lightroom and cameras write "IMG_1.XMP", so without this such a
 *  sidecar would be missed and a second one written beside it. */
export async function findOnDisk(p: string): Promise<string | null> {
  if (await exists(p)) return p;
  const dir = path.dirname(p);
  let listing = listings.get(dir);
  if (!listing || Date.now() - listing.at > LISTING_TTL_MS) {
    if (listings.size > 256) listings.clear();
    listing = { at: Date.now(), names: readdir(dir).catch(() => []) };
    listings.set(dir, listing);
  }
  const want = path.basename(p).toLowerCase();
  const name = (await listing.names).find((n) => n.toLowerCase() === want);
  return name ? path.join(dir, name) : null;
}

const onDiskOr = async (p: string) => (await findOnDisk(p)) ?? p;

/** Every sidecar name a file can have. A JPEG-like file only owns its full name: its stem name
 *  belongs to the RAW it was shot with. */
export function sidecarNamesOf(file: string, embedsMetadata: boolean): string[] {
  return embedsMetadata ? [fullSidecar(file)] : [stemSidecar(file), fullSidecar(file)];
}

/** The sidecars a write goes to. A JPEG-like file written as a sidecar uses the full name, as
 *  digiKam and darktable do, so it never clashes with its RAW's. With "full", an existing stem
 *  sidecar is kept in step too, since Lightroom and Lifer itself read that name first. */
export async function sidecarsToWrite(file: string, embedsMetadata: boolean, names: SidecarNames): Promise<string[]> {
  if (embedsMetadata) return [await onDiskOr(fullSidecar(file))];
  if (names === "both") return [await onDiskOr(stemSidecar(file)), await onDiskOr(fullSidecar(file))];
  if (names === "stem") return [await onDiskOr(stemSidecar(file))];
  const stem = await findOnDisk(stemSidecar(file));
  return stem ? [await onDiskOr(fullSidecar(file)), stem] : [await onDiskOr(fullSidecar(file))];
}

/** The sidecars of `file` that exist, by name. */
export async function existingSidecars(file: string, embedsMetadata: boolean): Promise<string[]> {
  const found: string[] = [];
  for (const p of sidecarNamesOf(file, embedsMetadata)) {
    const onDisk = await findOnDisk(p);
    if (onDisk) found.push(onDisk);
  }
  return found;
}

/** The name `sidecar` (of `source`) takes beside `target`: stem for stem, full for full. */
export function sidecarFor(target: string, sidecar: string, source: string): string {
  return sidecar.toLowerCase() === fullSidecar(source).toLowerCase() ? fullSidecar(target) : stemSidecar(target);
}

/** Moves each existing sidecar of `from` beside `to` under the matching name, never over a file
 *  already there. `move` does the actual rename or copy. */
export async function moveSidecars(
  from: string,
  to: string,
  embedsMetadata: boolean,
  move: (src: string, dest: string) => Promise<void>,
): Promise<void> {
  for (const sidecar of await existingSidecars(from, embedsMetadata)) {
    const dest = sidecarFor(to, sidecar, from);
    if (!(await findOnDisk(dest))) await move(sidecar, dest);
  }
}

/** The sidecars that go when `file` is removed. A RAW and its edited copy can share one stem.xmp;
 *  it stays while another file with that stem is still in the folder. The full-name sidecar is
 *  the file's alone. */
export async function unsharedSidecars(file: string, embedsMetadata: boolean): Promise<string[]> {
  const out: string[] = [];
  const full = await findOnDisk(fullSidecar(file));
  if (full) out.push(full);
  if (embedsMetadata) return out;
  const stem = path.basename(file, path.extname(file));
  const entries = await readdir(path.dirname(file)).catch(() => null);
  if (!entries) return out;
  const shared = entries.some(
    (name) =>
      name !== path.basename(file) &&
      path.extname(name).toLowerCase() !== ".xmp" &&
      path.basename(name, path.extname(name)) === stem,
  );
  const own = shared ? null : await findOnDisk(stemSidecar(file));
  if (own) out.push(own);
  return out;
}

// Marks a sidecar Lifer created next to a linked file, so later writes only touch Lifer's own.
export const LIFER_CREATOR_TOOL = "Lifer";
const CREATED_BY_LIFER = /CreatorTool(>|=")Lifer[<"]/;

/** True when Lifer created this sidecar (another app taking it over rewrites CreatorTool). */
export async function liferCreatedSidecar(sidecar: string): Promise<boolean> {
  try {
    return CREATED_BY_LIFER.test(await readFile(sidecar, "utf8"));
  } catch {
    return false;
  }
}
