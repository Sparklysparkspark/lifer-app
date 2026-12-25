// Apple Photos destination (Mac desktop only). AppleScript, as Send keywords does: PhotoKit's
// add-only access can't read photos back or write keywords. Keywords travel in the copy's own
// metadata, which Photos reads on import. Photos' dictionary has no delete, so a replaced edit
// gets a "Replaced" keyword instead.
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { APP_DATA_DIR } from "@lifer/core/config.js";
import { appName } from "../lib/appBuild.js";
import { extractKeywords } from "../uploads/exif.js";
import { applePhotosAvailable } from "../integrations/applePhotos/routes.js";
import {
  ADD_TO_ALBUM_SCRIPT,
  ApplePhotosError,
  IMPORT_SCRIPT,
  LOOKUP_SCRIPT,
  REACH_SCRIPT,
  SET_KEYWORDS_SCRIPT,
  parseLookup,
  parseSetKeywords,
  pickMatch,
  scriptErrorNumber,
  type PhotosCandidate,
  type PhotosProblem,
} from "../integrations/applePhotos/scripts.js";
import {
  LOOKUP_BATCH,
  PAUSE_MS,
  keywordsLiferAdded,
  realRunner,
  rememberKeywords,
  type Runner,
} from "../integrations/applePhotos/send.js";
import type { PublishAdapter, PublishDestination, PublishItem } from "./destination.js";
import { keepCopy, removeKept } from "./render.js";

const REPLACED_KEYWORD = "Replaced";

/** The same words Send keywords shows for these problems. */
export function problemMessage(problem: PhotosProblem): string {
  const name = appName();
  return problem === "automation_denied"
    ? `${name} isn't allowed to control Photos. In System Settings, open Privacy & Security, then Automation, turn on Photos under ${name}, and try again.`
    : "Photos couldn't be opened. Open Photos, then try again.";
}

/** Where imported copies live. With "Copy items to the Photos library" off, Photos only references
 *  the file it imported, so the copy must outlive the run's temp folder. */
export const PHOTOS_KEEP_DIR = path.join(APP_DATA_DIR, "publish-photos");

/** Bytes of the copies kept for a destination; 0 when there are none. */
export async function keptCopiesBytes(destinationId: string, keepDir: string = PHOTOS_KEEP_DIR): Promise<number> {
  const dir = path.join(keepDir, destinationId);
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  let total = 0;
  for (const e of entries)
    if (e.isFile()) total += (await stat(path.join(e.parentPath, e.name)).catch(() => null))?.size ?? 0;
  return total;
}

/** Removes a destination's kept copies. Photos may still point at them. */
export async function freeKeptCopies(destinationId: string, keepDir: string = PHOTOS_KEEP_DIR): Promise<void> {
  await removeKept(path.join(keepDir, destinationId));
}

export function applePhotosAdapter(
  dest: PublishDestination,
  runner: Runner = realRunner,
  keepDir: string = PHOTOS_KEEP_DIR,
): PublishAdapter {
  const run = async (script: string, args: string[], signal?: AbortSignal) => {
    try {
      return await runner.run(script, args, signal);
    } catch (err) {
      if (err instanceof ApplePhotosError && err.problem) throw new Error(problemMessage(err.problem), { cause: err });
      throw err;
    }
  };
  // Items found in Photos that this destination sent before: send updates their keywords in place.
  const updates = new Map<string, string>();

  return {
    async reachable(signal) {
      if (!applePhotosAvailable()) return { ok: false, reason: "Apple Photos is only on a Mac" };
      try {
        await runner.run(REACH_SCRIPT, [], signal);
        return { ok: true };
      } catch (err) {
        if (err instanceof ApplePhotosError && err.problem) return { ok: false, reason: problemMessage(err.problem) };
        throw err;
      }
    },

    async existing(items, signal) {
      const names = [...new Set(items.map((i) => i.filename))];
      const byName = new Map<string, PhotosCandidate[]>();
      for (let i = 0; i < names.length; i += LOOKUP_BATCH) {
        for (const c of parseLookup(await run(LOOKUP_SCRIPT, names.slice(i, i + LOOKUP_BATCH), signal))) {
          const key = c.name.toLowerCase();
          byName.set(key, [...(byName.get(key) ?? []), c]);
        }
        await runner.pause(PAUSE_MS);
      }
      const found = new Map<string, string>();
      for (const item of items) {
        const id = pickMatch(byName.get(item.filename.toLowerCase()) ?? [], item.takenAt);
        if (!id) continue;
        // shortcut: a re-edit kept under the same name and time counts as a metadata change and only
        // gets new keywords; tell the two apart if PublishItem ever carries the source hash.
        if (id === item.previousRef) updates.set(item.captureId, id);
        else found.set(item.captureId, id);
      }
      return found;
    },

    async send(file, item: PublishItem) {
      const keywords = await extractKeywords(file);
      const existingId = updates.get(item.captureId);
      let id: string;
      if (existingId) {
        updates.delete(item.captureId);
        const before = (await keywordsLiferAdded(dest.userId, [existingId])).get(existingId) ?? [];
        const out = parseSetKeywords(
          await run(SET_KEYWORDS_SCRIPT, [existingId, String(before.length), ...before, ...keywords]),
        );
        const wanted = new Set(keywords.map((k) => k.toLowerCase()));
        const after = [...before.filter((k) => wanted.has(k.toLowerCase())), ...out.added];
        await rememberKeywords(dest.userId, existingId, [...new Map(after.map((k) => [k.toLowerCase(), k])).values()]);
        id = existingId;
      } else {
        // One per destination, moment and sent bytes: a later version never replaces a file Photos uses.
        const kept = await keepCopy(file, path.join(keepDir, dest.id, item.captureId, item.sha1), item.sha1);
        const ids = (await run(IMPORT_SCRIPT, [kept])).split(/\r?\n/).filter(Boolean);
        if (ids.length === 0) throw new Error(`Photos didn't import ${item.filename}`);
        id = ids[0];
        // Photos read these from the file; remembered so a later update can replace them.
        await rememberKeywords(dest.userId, id, keywords);
      }
      await runner.pause(PAUSE_MS);
      return id;
    },

    async addToAlbums(refs, names) {
      for (const name of new Set(names)) {
        await run(ADD_TO_ALBUM_SCRIPT, [name, ...refs]);
        await runner.pause(PAUSE_MS);
      }
    },

    // The kept copy stays: the retired item is still in Photos and may only reference it.
    async retire(ref) {
      try {
        await run(SET_KEYWORDS_SCRIPT, [ref, "0", REPLACED_KEYWORD]);
      } catch (err) {
        // -1728: the person already removed it from Photos.
        if (err instanceof ApplePhotosError && scriptErrorNumber(err.message) === -1728) return;
        throw err;
      }
    },
  };
}
