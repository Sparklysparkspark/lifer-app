// Folder destination: a copy of each moment in a folder of the user's (a backup drive, a NAS
// share), filed as the library files it or all in one folder. Nothing there is ever overwritten,
// and a replaced copy goes to the system trash only while it's still the very file Lifer wrote.
import { constants } from "node:fs";
import { access, copyFile, mkdir, readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import type { Mode } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";
import { log } from "@lifer/core/lib/log.js";
import { filingFolderForCapture, filingTarget, tripFolderSql } from "../uploads/managedFolders.js";
import { getUserFileSettings } from "../lib/userFileSettings.js";
import { moveToSystemTrash } from "../lib/originalsWrite.js";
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

/** Copies `src` into `dir` as `name`, or " (2)", " (3)"... when another file has the name. A file
 *  already there with the same SHA-1 is this copy (a run stopped before its ledger write). */
// Not albums/export's copyWithoutOverwrite: it takes a same-size file for the same one, and an
// edited copy can keep its size.
async function placeCopy(src: string, dir: string, name: string, sha1: string): Promise<string> {
  const ext = path.extname(name);
  const stem = path.basename(name, ext);
  for (let n = 1; ; n++) {
    const target = path.join(dir, n === 1 ? name : `${stem} (${n})${ext}`);
    try {
      await copyFile(src, target, constants.COPYFILE_EXCL);
      return target;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
        // Only a partial copy of ours can be there: EXCL refused anything that already existed.
        await unlink(target).catch(() => {});
        throw err;
      }
      if ((await sha1Of(target)) === sha1) return target;
    }
  }
}

/** The .xmp sidecars render.ts wrote beside a copy whose format can't hold the metadata, each
 *  renamed to pair with `placed`, never replacing a file already there. */
async function placeSidecars(rendered: string, placed: string): Promise<void> {
  const from = path.basename(rendered);
  const fromStem = path.basename(from, path.extname(from));
  const to = path.basename(placed);
  const toStem = path.basename(to, path.extname(to));
  for (const entry of await readdir(path.dirname(rendered))) {
    if (entry === from || path.extname(entry).toLowerCase() !== ".xmp") continue;
    const name = entry.startsWith(from) ? to + entry.slice(from.length) : toStem + entry.slice(fromStem.length);
    await copyFile(
      path.join(path.dirname(rendered), entry),
      path.join(path.dirname(placed), name),
      constants.COPYFILE_EXCL,
    ).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "EEXIST") throw err;
      log.warn({ name }, "[publish] a file already has the sidecar's name; left as it is");
    });
  }
}

export function folderAdapter(dest: PublishDestination): PublishAdapter {
  const picked = typeof dest.config.path === "string" ? dest.config.path : "";
  const root = path.isAbsolute(picked) ? path.resolve(picked) : "";
  const flat = dest.config.layout === "flat";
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
        return { ok: false, reason: "Lifer can't write to the folder. Check its permissions." };
      }
      return { ok: true };
    },

    async existing(items, signal) {
      const res = await pool.query<{ capture_id: string; remote_ref: string }>(
        `SELECT capture_id, remote_ref FROM publish_ledger WHERE destination_id = $1 AND capture_id = ANY($2::uuid[])`,
        [dest.id, items.map((i) => i.captureId)],
      );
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
      const placed = await placeCopy(file, dir, item.filename, item.sha1);
      await placeSidecars(file, placed);
      return path.relative(root, placed);
    },

    // A folder has no albums.
    addToAlbums: async () => {},

    async retire(ref, sentSha1) {
      const full = inside(ref);
      // Gone, or changed since Lifer wrote it: the user's now, so left alone.
      if (!full || (await sha1Of(full)) !== sentSha1) return;
      await moveToSystemTrash([full]);
    },
  };
}
