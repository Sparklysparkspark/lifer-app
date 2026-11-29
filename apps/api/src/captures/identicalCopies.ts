// Linked versions that are the very same picture as another file of their photo, with only their
// tags different (Lifer's keywords, a rating): left behind by merging libraries or importing the
// same export twice. Found in the background; the user moves them to Trash from Settings.
import { existsSync } from "node:fs";
import path from "node:path";
import { stat } from "node:fs/promises";
import { pool } from "@lifer/core/db.js";
import { createJob, type JobContext } from "../lib/job.js";
import { imageDataHash } from "../uploads/exif.js";

export interface CopyFile {
  captureId: string;
  photoId: string | null;
  fileName: string;
  bytes: number;
}

export interface IdenticalCopies {
  captureIds: string[];
  photos: number;
  bytes: number;
  /** Per photo, the file kept and its copies, for the user to compare before anything moves. */
  groups: Array<{ keep: CopyFile; copies: CopyFile[] }>;
}

export const identicalCopiesJob = createJob<IdenticalCopies>("identical-copies");

// The last look's copies per user, so a photo's Versions panel can say which ones they are.
const lastFound = new Map<string, Set<string>>();
export const isKnownIdenticalCopy = (userId: string, captureId: string) =>
  lastFound.get(userId)?.has(captureId) ?? false;

interface Member {
  captureId: string;
  photoId?: string | null;
  /** May go to Trash: a hidden version whose files are all photos Lifer stores (no RAW). */
  removable: boolean;
  files: Array<{ ref: string; size: number }>;
}

/** Which members repeat a picture an earlier member already has, each with the member it
 *  repeats. The first member (the photo as shown) is always kept, and so is anything with a file
 *  whose picture can't be read. */
export async function copiesIn<M extends Member>(members: M[], hashOf: (ref: string) => Promise<string | null>) {
  const keptBy = new Map<string, M>();
  const keptRefs = new Set<string>();
  const copies: Array<{ copy: M; of: M }> = [];
  for (const [i, m] of members.entries()) {
    const hashes = await Promise.all(m.files.map((f) => hashOf(f.ref)));
    // Two photos pointing at one file aren't copies: trashing one would take the other's file.
    const sharesAFile = m.files.some((f) => keptRefs.has(f.ref));
    if (i > 0 && m.removable && !sharesAFile && hashes.every((h) => h !== null && keptBy.has(h)))
      copies.push({ copy: m, of: keptBy.get(hashes[0]!)! });
    else {
      for (const h of hashes) if (h && !keptBy.has(h)) keptBy.set(h, m);
      for (const f of m.files) keptRefs.add(f.ref);
    }
  }
  return copies;
}

async function findIdenticalCopies(ctx: JobContext<IdenticalCopies>, userId: string): Promise<IdenticalCopies> {
  const res = await pool.query<{
    group_id: string;
    capture_id: string;
    displayed: boolean;
    is_group: boolean;
    photo_id: string | null;
    ref: string;
    kind: string;
    managed: boolean;
    file_size: string | null;
  }>(
    // Every capture of each photo with linked versions: the group's own first unless a version is
    // shown in its place, then the versions oldest first.
    `WITH members AS (
       SELECT cv.group_capture_id AS group_id, cv.capture_id, cv.displayed, false AS is_group, c.created_at
       FROM capture_versions cv JOIN captures_all c ON c.id = cv.capture_id AND c.deleted_at IS NULL
       WHERE cv.user_id = $1 AND cv.state = 'linked'
       UNION
       SELECT g.id, g.id, false, true, g.created_at
       FROM captures_all g
       WHERE g.deleted_at IS NULL AND g.id IN (SELECT group_capture_id FROM capture_versions WHERE user_id = $1 AND state = 'linked')
     )
     -- A version shown as its photo lends the group its picture (photo rows swap), so it's seen
     -- through the group's current photo.
     SELECT m.group_id, m.capture_id, m.displayed, m.is_group, o.ref, o.kind, o.managed, o.file_size,
            CASE WHEN m.displayed THEN g.current_photo_id ELSE c.current_photo_id END AS photo_id
     FROM members m JOIN originals o ON o.capture_id = m.capture_id
     JOIN captures_all c ON c.id = m.capture_id JOIN captures_all g ON g.id = m.group_id
     ORDER BY m.group_id, m.displayed DESC, m.is_group DESC, m.created_at, m.capture_id`,
    [userId],
  );
  const groups = new Map<string, Map<string, Member & { kinds: Set<string>; managed: boolean }>>();
  for (const r of res.rows) {
    const group = groups.get(r.group_id) ?? new Map();
    groups.set(r.group_id, group);
    const m = group.get(r.capture_id) ?? {
      captureId: r.capture_id,
      photoId: r.photo_id,
      removable: !r.is_group && !r.displayed,
      files: [],
      kinds: new Set<string>(),
      managed: true,
    };
    m.files.push({ ref: r.ref, size: Number(r.file_size ?? 0) });
    m.kinds.add(r.kind);
    m.managed &&= r.managed;
    group.set(r.capture_id, m);
  }

  const hashes = new Map<string, Promise<string | null>>();
  const hashOf = (ref: string) => {
    if (!hashes.has(ref))
      hashes.set(ref, existsSync(ref) ? imageDataHash(ref).catch(() => null) : Promise.resolve(null));
    return hashes.get(ref)!;
  };
  ctx.update({ total: groups.size, processed: 0 });
  const found: IdenticalCopies = { captureIds: [], photos: 0, bytes: 0, groups: [] };
  const sizeOf = async (m: Member) => {
    let bytes = 0;
    for (const f of m.files) bytes += f.size || (await stat(f.ref).catch(() => null))?.size || 0;
    return bytes;
  };
  const fileOf = async (m: Member): Promise<CopyFile> => ({
    captureId: m.captureId,
    photoId: m.photoId ?? null,
    fileName: path.basename(m.files[0]?.ref ?? ""),
    bytes: await sizeOf(m),
  });
  let processed = 0;
  for (const group of groups.values()) {
    ctx.throwIfCancelled();
    const members = [...group.values()].map((m) => ({
      ...m,
      // Only stored JPEGs: a RAW or a file of the user's own folder is never offered for Trash.
      removable: m.removable && m.managed && [...m.kinds].every((k) => k === "jpeg"),
    }));
    // Nothing to remove means nothing worth reading.
    if (members.some((m, i) => i > 0 && m.removable)) {
      const copies = await copiesIn(members, hashOf);
      if (copies.length > 0) found.photos++;
      // One row per kept file, its copies beside it.
      const byKeep = new Map<string, { keep: CopyFile; copies: CopyFile[] }>();
      for (const { copy, of } of copies) {
        const row = byKeep.get(of.captureId) ?? { keep: await fileOf(of), copies: [] };
        byKeep.set(of.captureId, row);
        const file = await fileOf(copy);
        row.copies.push(file);
        found.captureIds.push(copy.captureId);
        found.bytes += file.bytes;
      }
      found.groups.push(...byKeep.values());
    }
    ctx.update({ processed: ++processed });
  }
  lastFound.set(userId, new Set(found.captureIds));
  return found;
}

export const startIdenticalCopiesLook = (userId: string) =>
  identicalCopiesJob.start((ctx) => findIdenticalCopies(ctx, userId));

