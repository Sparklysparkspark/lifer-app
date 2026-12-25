// Immich destination: sends through the user's one Immich link (immich_links), never a second copy of
// its key. Immich dedupes by SHA-1, so `existing` asks it which copies it already holds.
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { ImmichClient, ImmichError } from "../integrations/immich/client.js";
import { loadLink } from "../integrations/immich/sync.js";
import type { PublishAdapter, PublishDestination } from "./destination.js";

export const RELINK_REASON = "Link Immich again";

export function immichAdapter(dest: PublishDestination): PublishAdapter {
  // One link read and one album list per run (an adapter lives for one run).
  let linked: Promise<ImmichClient | null> | undefined;
  let albumIds: Promise<Map<string, string>> | undefined;
  // Duplicates sitting in Immich's trash, by capture id: not there for the user, so send restores them.
  const trashed = new Map<string, string>();

  const client = () =>
    (linked ??= loadLink(dest.userId).then((l) => (l ? new ImmichClient(l.serverUrl, l.apiKey) : null)));
  const linkedClient = async () => {
    const c = await client();
    if (!c) throw new ImmichError(RELINK_REASON);
    return c;
  };

  return {
    async reachable() {
      const c = await client();
      if (!c) return { ok: false, reason: RELINK_REASON };
      try {
        await c.version();
        await c.me();
        return { ok: true };
      } catch (err) {
        // Immich asleep or down waits for the next tick; a refused key needs the user, so the run fails.
        if (err instanceof ImmichError && (err.status === null || err.status >= 500))
          return { ok: false, reason: err.message };
        throw err;
      }
    },

    async existing(items) {
      const checks = await (await linkedClient()).checkUploads(items.map((i) => ({ id: i.captureId, sha1: i.sha1 })));
      const found = new Map<string, string>();
      for (const r of checks) {
        if (r.action !== "reject" || !r.assetId) continue;
        if (r.isTrashed) trashed.set(r.id, r.assetId);
        else found.set(r.id, r.assetId);
      }
      return found;
    },

    async send(file, item) {
      const c = await linkedClient();
      // Immich refuses an upload of bytes it holds, trashed or not, so the trashed one comes back.
      const inTrash = trashed.get(item.captureId);
      if (inTrash) {
        await c.restoreFromTrash([inTrash]);
        trashed.delete(item.captureId);
        return inTrash;
      }
      const when = (item.takenAt ?? (await stat(file)).mtime).toISOString();
      // render.ts writes a sidecar beside the copy for formats that can't hold metadata (HEIC and the like).
      const dir = path.dirname(file);
      const sidecar = (await readdir(dir)).find((f) => f.toLowerCase().endsWith(".xmp"));
      const res = await c.upload(file, {
        fileCreatedAt: when,
        fileModifiedAt: when,
        filename: item.filename,
        sidecar: sidecar ? path.join(dir, sidecar) : undefined,
      });
      return res.id;
    },

    // Lifer album names map to Immich albums by exact name: reused when there, created once when not.
    async addToAlbums(refs, names) {
      const c = await linkedClient();
      const byName = await (albumIds ??= c.albums().then((list) => {
        const m = new Map<string, string>();
        for (const a of list) if (!m.has(a.albumName)) m.set(a.albumName, a.id);
        return m;
      }));
      for (const name of new Set(names)) {
        const id = byName.get(name);
        if (id) await c.addToAlbum(id, refs);
        else byName.set(name, (await c.createAlbum(name, refs)).id);
      }
    },

    // An Immich asset's bytes never change, so the one Lifer sent is still `sentSha1`: archived, never deleted.
    async retire(ref) {
      await (await linkedClient()).archive([ref]);
    },
  };
}
