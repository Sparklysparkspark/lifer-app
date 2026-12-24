// The Library's folder tree: the real folders holding the visible photos' originals, with each
// folder's photo count per mode, so one answer serves a single mode's view and the All view. Built
// from the database only; a drive's state comes from the mount listing, never a blocking file call.
import { promises as fs } from "node:fs";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import type { Mode } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";
import { requireScope } from "../auth/session.js";
import { capturesFor, viewModes } from "../lib/modes.js";
import { replies, withSchemas } from "../lib/schema.js";
import { mountedVolumes } from "../storageVolumes/resolve.js";
import { libraryStamp } from "./routes.js";

// A file on a drive is keyed by the drive, so its folders stay put whatever the drive mounts as.
const DRIVE_KEY = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(.*)$/;
const FILE_KEY = `CASE WHEN o.volume_id IS NOT NULL AND o.volume_relative_path IS NOT NULL
  THEN o.volume_id::text || ':' || o.volume_relative_path ELSE o.ref END`;
// The tree is cached while the library stamp holds, and a minute at most, for moved files.
const TREE_TTL_MS = 60_000;
// A drive that doesn't answer this fast (a hung network share) shows as not connected.
const PROBE_MS = 2_000;
const LISTING_MAX_AGE_MS = 10_000;

/** The folder above a path, either separator; null at the top. */
export function parentDir(p: string): string | null {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : null;
}

export interface FolderNode {
  key: string;
  parent: string | null;
  name: string;
  /** Photos in the folder or below, per mode; a mode with none is left out. */
  counts: Partial<Record<Mode, number>>;
}

/** The tree for each photo's mode and file keys: folders holding photos, folders where branches
 *  meet, and each drive's root, every count including subfolders and each photo counted once. */
export function buildFolderTree(photos: Array<{ mode: Mode; files: string[] }>): FolderNode[] {
  const counts = new Map<string, Partial<Record<Mode, number>>>();
  const children = new Map<string, Set<string>>();
  const holding = new Set<string>();
  const driveRoots = new Set<string>();
  for (const { mode, files } of photos) {
    const seen = new Set<string>();
    for (const file of files) {
      const dir = parentDir(file) ?? file.slice(0, 1);
      holding.add(dir);
      for (let at: string | null = dir, child: string | null = null; at !== null; child = at, at = parentDir(at)) {
        if (child) children.set(at, (children.get(at) ?? new Set()).add(child));
        if (seen.has(at)) break;
        seen.add(at);
        const c = counts.get(at) ?? {};
        c[mode] = (c[mode] ?? 0) + 1;
        counts.set(at, c);
        if (parentDir(at) === null && DRIVE_KEY.test(at)) driveRoots.add(at);
      }
    }
  }
  const kept = new Set([...holding, ...driveRoots]);
  for (const [dir, kids] of children) if (kids.size > 1) kept.add(dir);
  const keptParent = (key: string) => {
    for (let at = parentDir(key); at !== null; at = parentDir(at)) if (kept.has(at)) return at;
    return null;
  };
  return [...kept].sort().map((key) => {
    const parent = keptParent(key);
    return { key, parent, name: parent ? key.slice(parent.length + 1) : key, counts: counts.get(key) ?? {} };
  });
}

/** The gallery's `folder` filter: an original in one of the folders (tree keys) or below. */
export function folderFilterSql(folders: string[], param: (v: unknown) => string): string {
  if (folders.length === 0) return "";
  const paths: string[] = [];
  const drives: string[] = [];
  const driveDirs: string[] = [];
  for (const f of folders) {
    const m = DRIVE_KEY.exec(f);
    if (m) {
      drives.push(m[1]);
      driveDirs.push(m[2]);
    } else paths.push(f);
  }
  const under = (col: string) => `(starts_with(${col}, f.dir || '/') OR starts_with(${col}, f.dir || '\\'))`;
  return `AND EXISTS (SELECT 1 FROM originals fo WHERE fo.capture_id = c.id AND fo.ref_type = 'path' AND (
             ((fo.volume_id IS NULL OR fo.volume_relative_path IS NULL)
               AND EXISTS (SELECT 1 FROM unnest(${param(paths)}::text[]) f(dir) WHERE ${under("fo.ref")}))
             OR (fo.volume_relative_path IS NOT NULL AND EXISTS (
               SELECT 1 FROM unnest(${param(drives)}::uuid[], ${param(driveDirs)}::text[]) f(vol, dir)
                WHERE fo.volume_id = f.vol AND ${under("fo.volume_relative_path")}))))`;
}

const treeCache = new Map<string, { stamp: string; at: number; nodes: FolderNode[] }>();

/** Test hook: forget the cached trees. */
export function clearFolderTreeCache(): void {
  treeCache.clear();
}

async function folderTree(userId: string, modes: Mode[]): Promise<FolderNode[]> {
  const key = `${userId}|${modes.join(",")}`;
  const stamp = await libraryStamp(userId);
  const hit = treeCache.get(key);
  if (hit && hit.stamp === stamp && Date.now() - hit.at < TREE_TTL_MS) return hit.nodes;
  // Every photo the grid lists with no filters (it needs a current photo); filters don't apply here.
  const res = await pool.query<{ mode: Mode; files: string[] }>(
    `SELECT c.domain AS mode, array_agg(DISTINCT ${FILE_KEY}) AS files
       FROM ${capturesFor(modes)} c JOIN originals o ON o.capture_id = c.id AND o.ref_type = 'path'
      WHERE c.user_id = $1 AND c.current_photo_id IS NOT NULL
      GROUP BY c.id, c.domain`,
    [userId],
  );
  const nodes = buildFolderTree(res.rows);
  if (treeCache.size > 100) treeCache.delete(treeCache.keys().next().value!);
  treeCache.set(key, { stamp, at: Date.now(), nodes });
  return nodes;
}

const settle = <T>(p: Promise<T>, fallback: T): Promise<T> =>
  Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(r, PROBE_MS, fallback).unref())]);

// One check per root at a time: a stat on a hung share holds a thread until it returns.
const rootChecks = new Map<string, Promise<boolean>>();

/** Whether a root folder answers as a folder within PROBE_MS. */
export function rootConnected(root: string): Promise<boolean> {
  let check = rootChecks.get(root);
  if (!check) {
    check = fs
      .stat(root)
      .then(
        (s) => s.isDirectory(),
        () => false,
      )
      .finally(() => rootChecks.delete(root));
    rootChecks.set(root, check);
  }
  return settle(check, false);
}

/** Each drive's name and whether it's connected now, without waiting long on one that hangs. */
async function driveStates(ids: string[]): Promise<Map<string, { label: string; connected: boolean }>> {
  if (ids.length === 0) return new Map();
  const res = await pool.query<{
    id: string;
    kind: "drive" | "root";
    label: string;
    platform_volume_id: string | null;
    root_path: string | null;
    removed_at: Date | null;
  }>(
    `SELECT id, kind, label, platform_volume_id, root_path, removed_at FROM storage_volumes WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  const mounted = res.rows.some((r) => r.kind === "drive") ? await settle(mountedVolumes(LISTING_MAX_AGE_MS), []) : [];
  const states = await Promise.all(
    res.rows.map(async (r) => {
      const connected =
        r.kind === "drive"
          ? mounted.some((v) => v.platformVolumeId === r.platform_volume_id)
          : r.removed_at === null && !!r.root_path && (await rootConnected(r.root_path));
      return [r.id, { label: r.label, connected }] as const;
    }),
  );
  return new Map(states);
}

const FolderNodeSchema = Type.Object({
  key: Type.String({ description: "Pass as the gallery's folder filter" }),
  parent: Type.Union([Type.String(), Type.Null()]),
  name: Type.String({ description: "The path below its parent; a top folder's whole path, or a drive's name" }),
  counts: Type.Record(Type.String(), Type.Integer(), {
    description: "Photos in the folder or below, per mode (only modes with photos there)",
  }),
  connected: Type.Boolean({ description: "False for a folder on a drive that isn't connected now" }),
});

export async function galleryFolderRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  app.get(
    "/gallery/folders",
    {
      preValidation: requireScope("gallery.read"),
      schema: { response: replies(Type.Object({ folders: Type.Array(FolderNodeSchema) })) },
    },
    async (request) => {
      const userId = request.user!.id;
      const nodes = await folderTree(userId, await viewModes(request));
      const roots = new Set(nodes.flatMap((n) => DRIVE_KEY.exec(n.key)?.[1] ?? []));
      const drives = await driveStates([...roots]);
      return {
        folders: nodes.map((n) => {
          const drive = drives.get(DRIVE_KEY.exec(n.key)?.[1] ?? "");
          const root = drive && n.parent === null;
          return { ...n, name: root ? drive.label : n.name, connected: drive?.connected ?? true };
        }),
      };
    },
  );
}
