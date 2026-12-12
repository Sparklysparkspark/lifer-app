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
  /** May go to Trash: only stored JPEGs. One with a RAW, or a file of the user's own folder, stays. */
  removable: boolean;
  /** The photo's main file; its versions move to another before it goes (promote). */
  isGroup: boolean;
}

export interface IdenticalCopies {
  /** Every file but the one each set keeps by default. */
  captureIds: string[];
  photos: number;
  bytes: number;
  /** Each set of files that are the same picture, and the one kept unless the user picks another. */
  groups: Array<{ keep: string; files: CopyFile[] }>;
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

/** Members that are the same picture, in sets of two or more where at least one may go. A member
 *  with a file that can't be read, or one sharing the very file of a member already counted (two
 *  photos of one file: trashing one would take the other's), is left out. */
export async function identicalSets<M extends Member>(members: M[], hashOf: (ref: string) => Promise<string | null>) {
  const byPicture = new Map<string, M[]>();
  const refs = new Set<string>();
  for (const m of members) {
    if (m.files.length === 0 || m.files.some((f) => refs.has(f.ref))) continue;
    for (const f of m.files) refs.add(f.ref);
    const hashes = await Promise.all(m.files.map((f) => hashOf(f.ref)));
    if (hashes.some((h) => h === null)) continue;
    const key = [...hashes].sort().join("|");
    byPicture.set(key, [...(byPicture.get(key) ?? []), m]);
  }
  return [...byPicture.values()].filter((set) => set.length > 1 && set.some((m) => m.removable));
}

/** The member a set keeps unless the user picks another: one that can't go, else the plainest
 *  name (IMG_1.jpg before IMG_1-2.jpg and IMG_1-2-2.jpg). */
export function defaultKeep<M extends Member>(set: M[]): M {
  const suffix = (m: M) => {
    const name = path.basename(m.files[0]?.ref ?? "").replace(/\.[^.]+$/, "");
    return [Number(/-(\d+)$/.exec(name)?.[1] ?? 0), name.length, name] as const;
  };
  return [...set].sort((a, b) => {
    if (a.removable !== b.removable) return a.removable ? 1 : -1;
    const [x, y] = [suffix(a), suffix(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2]);
  })[0]!;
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
  const groups = new Map<string, Map<string, Member & { isGroup: boolean; kinds: Set<string>; managed: boolean }>>();
  for (const r of res.rows) {
    const group = groups.get(r.group_id) ?? new Map();
    groups.set(r.group_id, group);
    const m = group.get(r.capture_id) ?? {
      captureId: r.capture_id,
      photoId: r.photo_id,
      isGroup: r.is_group,
      removable: true,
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
  const fileOf = async (m: Member & { isGroup: boolean }): Promise<CopyFile> => ({
    captureId: m.captureId,
    photoId: m.photoId ?? null,
    fileName: path.basename(m.files[0]?.ref ?? ""),
    bytes: await sizeOf(m),
    removable: m.removable,
    isGroup: m.isGroup,
  });
  let processed = 0;
  for (const group of groups.values()) {
    ctx.throwIfCancelled();
    const members = [...group.values()].map((m) => ({
      ...m,
      // Only stored JPEGs: a RAW or a file of the user's own folder is never offered for Trash.
      removable: m.removable && m.managed && [...m.kinds].every((k) => k === "jpeg"),
    }));
    // Two files at least, one of which may go: else nothing worth reading.
    if (members.length > 1 && members.some((m) => m.removable)) {
      for (const set of await identicalSets(members, hashOf)) {
        const keep = defaultKeep(set);
        found.photos++;
        const files = await Promise.all(set.map(fileOf));
        for (const f of files) {
          if (f.captureId === keep.captureId) continue;
          found.captureIds.push(f.captureId);
          if (f.removable) found.bytes += f.bytes;
        }
        found.groups.push({ keep: keep.captureId, files });
      }
    }
    ctx.update({ processed: ++processed });
  }
  lastFound.set(userId, new Set(found.captureIds));
  return found;
}

let jobOwner: string | null = null;

/** The job is process-wide: only the user who started it sees its results or can cancel it. */
export const ownsIdenticalCopiesJob = (userId: string) => jobOwner === null || jobOwner === userId;

export function startIdenticalCopiesLook(userId: string): boolean {
  const started = identicalCopiesJob.start((ctx) => findIdenticalCopies(ctx, userId));
  if (started) jobOwner = userId;
  return started;
}
