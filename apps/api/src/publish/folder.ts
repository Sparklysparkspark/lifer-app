// Folder destination: a copy of each moment in a folder of the user's (a backup drive, a NAS
// share), filed as the library files it or all in one folder. Nothing of the user's is ever
// overwritten: a copy is replaced in place, or a replaced one goes to the system trash, only while
// it's still the very file Lifer wrote.
import { constants } from "node:fs";
import { access, copyFile, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { Mode } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";
import { log } from "@lifer/core/lib/log.js";
import { filingFolderForCapture, filingTarget, tripFolderSql } from "../uploads/managedFolders.js";
import { getUserFileSettings } from "../lib/userFileSettings.js";
import { moveToSystemTrash } from "../lib/originalsWrite.js";
import { appName } from "../lib/appBuild.js";
import { copyWithoutOverwrite, partialPath, placeNew, removeStalePartials } from "../albums/export.js";
import type { PublishAdapter, PublishDestination } from "./destination.js";
import { fileSha1 } from "./render.js";

const sha1Of = (file: string) => fileSha1(file).catch(() => null);

/** The moment's filing folder relative to its rule's base (a trip's folder keeps its own name). */
async function subfolder(captureId: string): Promise<string> {
  const folder = await filingFolderForCapture(captureId, "edit");
  if (!folder) return "";
  const c = (
    await pool.query<{ user_id: string; domain: Mode; trip: string | null }>(
      `SELECT c.user_id, c.domain, ${tripFolderSql("t", "c.domain")} AS trip
         FROM captures_all c LEFT JOIN trips t ON t.id = c.trip_id WHERE c.id = $1`,
      [captureId],
    )
  ).rows[0];
  if (!c) return "";
  const base =
    c.trip ?? (await filingTarget(c.user_id, "edit", {}, await getUserFileSettings(c.user_id, c.domain))).base;
  const rel = path.relative(base, folder);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return "";
  return c.trip ? path.join(path.basename(c.trip), rel) : rel;
}

/** Places the .xmp sidecars render.ts wrote beside a copy whose format can't hold the metadata,
 *  each renamed to pair with `placed`. One already there is replaced only while its bytes are still
 *  what Lifer wrote (`ours`, ref to SHA-1). Answers the sidecars that are now Lifer's, by ref. */
async function placeSidecars(
  rendered: string,
  placed: string,
  refOf: (full: string) => string,
  ours: Record<string, string>,
): Promise<Record<string, string>> {
  const from = path.basename(rendered);
  const fromStem = path.basename(from, path.extname(from));
  const to = path.basename(placed);
  const toStem = path.basename(to, path.extname(to));
  const placedNow: Record<string, string> = {};
  for (const entry of await readdir(path.dirname(rendered))) {
    if (entry === from || path.extname(entry).toLowerCase() !== ".xmp") continue;
    const name = entry.startsWith(from) ? to + entry.slice(from.length) : toStem + entry.slice(fromStem.length);
    const src = path.join(path.dirname(rendered), entry);
    const target = path.join(path.dirname(placed), name);
    const ref = refOf(target);
    const sha1 = await fileSha1(src);
    const there = await sha1Of(target);
    if (there === sha1) {
      placedNow[ref] = sha1;
      continue;
    }
    if (there !== null && there !== ours[ref]) {
      log.warn({ name }, "[publish] a file already has the sidecar's name; left as it is");
      continue;
    }
    // Written whole under a hidden name, then given its own; Lifer's older sidecar is swapped out.
    const partial = partialPath(target);
    await copyFile(src, partial);
    if (there !== null) await rename(partial, target);
    else if (!(await placeNew(partial, target))) {
      await rm(partial, { force: true });
      log.warn({ name }, "[publish] a file already has the sidecar's name; left as it is");
      continue;
    }
    placedNow[ref] = sha1;
  }
  return placedNow;
}

export function folderAdapter(dest: PublishDestination): PublishAdapter {
  const picked = typeof dest.config.path === "string" ? dest.config.path : "";
  const root = path.isAbsolute(picked) ? path.resolve(picked) : "";
  const flat = dest.config.layout === "flat";
  const swept = new Set<string>();
  // Ledger refs are relative to the folder; one that leads out of it is never touched.
  const inside = (ref: string) => {
    const full = path.resolve(root, ref);
    return full.startsWith(root + path.sep) ? full : null;
  };

  return {
    async reachable() {
      if (!root) return { ok: false, reason: "Choose the folder to publish to." };
      try {
        if (!(await stat(root)).isDirectory()) throw new Error("not a folder");
      } catch {
        return {
          ok: false,
          reason: "The folder isn't there. If it's on a drive, connect it and publishing carries on.",
        };
      }
      try {
        await access(root, constants.W_OK);
      } catch {
        return { ok: false, reason: `${appName()} can't write to the folder. Check its permissions.` };
      }
      return { ok: true };
    },

    async existing(items, signal) {
      const res = await pool.query<{ capture_id: string; remote_ref: string }>(
        `SELECT capture_id, remote_ref FROM publish_ledger
          WHERE destination_id = $1 AND capture_id = ANY($2::uuid[]) AND sidecars = '{}'::jsonb`,
        [dest.id, items.map((i) => i.captureId)],
      );
      // A copy with sidecars always goes to send, which refreshes them for a metadata change.
      const refs = new Map(res.rows.map((r) => [r.capture_id, r.remote_ref]));
      const out = new Map<string, string>();
      for (const item of items) {
        if (signal.aborted) break;
        const ref = refs.get(item.captureId);
        const full = ref && inside(ref);
        if (full && (await sha1Of(full)) === item.sha1) out.set(item.captureId, ref);
      }
      return out;
    },

    async send(file, item) {
      const dir = path.join(root, flat ? "" : await subfolder(item.captureId));
      await mkdir(dir, { recursive: true });
      if (!swept.has(dir)) {
        swept.add(dir);
        await removeStalePartials(dir);
      }
      // A file already there with the same bytes is this copy (a run stopped before its ledger write).
      const prev = item.replaceSha1 && item.previousRef ? inside(item.previousRef) : null;
      let placed: string;
      if (prev && (await sha1Of(prev)) === item.replaceSha1) {
        // Only the metadata changed and the old copy is still Lifer's: swapped in whole, same path.
        const partial = partialPath(prev);
        await copyFile(file, partial);
        await rename(partial, prev);
        placed = prev;
      } else placed = (await copyWithoutOverwrite(file, dir, item.filename, item.sha1)).target;
      const ref = path.relative(root, placed);
      const sidecars = await placeSidecars(
        file,
        placed,
        (full) => path.relative(root, full),
        item.previousSidecars ?? {},
      );
      return Object.keys(sidecars).length > 0 ? { ref, sidecars } : ref;
    },

    // A folder has no albums.
    addToAlbums: async () => {},

    async retire(ref, sentSha1, sidecars) {
      const full = inside(ref);
      // Gone, or changed since Lifer wrote it: the user's now, so left alone (sidecars too).
      if (!full || (await sha1Of(full)) !== sentSha1) return;
      const ours: string[] = [];
      for (const [r, sha1] of Object.entries(sidecars ?? {})) {
        const f = inside(r);
        if (f && (await sha1Of(f)) === sha1) ours.push(f);
      }
      await moveToSystemTrash([full, ...ours]);
    },
  };
}
