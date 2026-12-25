// A publish destination (migration 255) and the adapter each kind fills: folder.ts, immich.ts,
// applePhotos.ts. The engine (run.ts) only talks to a destination through this shape.
import { DEFAULT_PUBLISH_RULE, type DestinationKind, type PublishCounts, type PublishRule } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";
import { folderAdapter } from "./folder.js";
import { immichAdapter } from "./immich.js";
import { applePhotosAdapter } from "./applePhotos.js";

export type PublishState = "idle" | "sent" | "waiting" | "failed";

export interface PublishDestination {
  id: string;
  userId: string;
  kind: DestinationKind;
  name: string;
  /** folder: { path, layout: 'library' | 'flat' }; immich: { albums: boolean }. */
  config: Record<string, unknown>;
  rule: PublishRule;
  hideSensitive: boolean;
  retireReplaced: boolean;
  paused: boolean;
  confirmedAt: Date | null;
  lastRunAt: Date | null;
  lastState: PublishState;
  lastReason: string | null;
  lastCounts: PublishCounts | null;
}

/** One moment ready to go: its rendered copy's SHA-1 and what the adapter needs to place it. */
export interface PublishItem {
  captureId: string;
  /** The sent file's name, the shown original's own. */
  filename: string;
  takenAt: Date | null;
  sha1: string;
  /** The rendered copy on disk, for a destination that compares files. */
  file?: string;
  /** Lifer album names the moment is in, for kinds that place photos in albums. */
  albums: string[];
  /** What the ledger says was sent for this moment before, if anything. */
  previousRef: string | null;
  /** Sidecars the ledger says were written beside that copy, by ref to SHA-1. */
  previousSidecars?: Record<string, string>;
  /** Set when only the metadata changed: the previous copy may be replaced in place while its
   *  bytes are still this SHA-1. */
  replaceSha1?: string;
}

/** A send's remote ref, with the sidecars written beside it (ref to SHA-1) when there are any. */
export type Sent = string | { ref: string; sidecars: Record<string, string> };

export type Reachability = { ok: true } | { ok: false; reason: string };

export interface PublishAdapter {
  /** Whether the destination can take photos now, or why not (a drive unplugged, Immich down). */
  reachable(signal: AbortSignal): Promise<Reachability>;
  /** Which items are already there (by SHA-1 or lookup), as capture id to what send would answer. */
  existing(items: PublishItem[], signal: AbortSignal): Promise<Map<string, Sent>>;
  /** Sends one rendered file; answers its remote ref. Never overwrites anything Lifer did not send. */
  send(file: string, item: PublishItem): Promise<Sent>;
  addToAlbums(refs: string[], names: string[]): Promise<void>;
  /** Retires an item Lifer sent and later replaced, with its `sidecars`; leaves it alone unless its
   *  bytes are still `sentSha1`. */
  retire(ref: string, sentSha1: string, sidecars?: Record<string, string>): Promise<void>;
}

/** Whether a destination places photos in albums, so a moment added to an album goes again. */
export function tracksAlbums(dest: PublishDestination): boolean {
  if (dest.kind === "applePhotos") return true;
  return dest.kind === "immich" && dest.config.albums === true;
}

export function adapterFor(dest: PublishDestination): PublishAdapter {
  if (dest.kind === "folder") return folderAdapter(dest);
  if (dest.kind === "immich") return immichAdapter(dest);
  return applePhotosAdapter(dest);
}

interface DestinationRow {
  id: string;
  user_id: string;
  kind: DestinationKind;
  name: string;
  config: Record<string, unknown>;
  rule: Partial<PublishRule>;
  hide_sensitive: boolean;
  retire_replaced: boolean;
  paused: boolean;
  confirmed_at: Date | null;
  last_run_at: Date | null;
  last_state: PublishState;
  last_reason: string | null;
  last_counts: PublishCounts | null;
}

export const toDestination = (r: DestinationRow): PublishDestination => ({
  id: r.id,
  userId: r.user_id,
  kind: r.kind,
  name: r.name,
  config: r.config,
  rule: { ...DEFAULT_PUBLISH_RULE, ...r.rule },
  hideSensitive: r.hide_sensitive,
  retireReplaced: r.retire_replaced,
  paused: r.paused,
  confirmedAt: r.confirmed_at,
  lastRunAt: r.last_run_at,
  lastState: r.last_state,
  lastReason: r.last_reason,
  lastCounts: r.last_counts,
});

/** The destination, only when `userId` owns it. */
export async function loadDestination(id: string, userId: string): Promise<PublishDestination | null> {
  const res = await pool.query<DestinationRow>(`SELECT * FROM publish_destinations WHERE id = $1 AND user_id = $2`, [
    id,
    userId,
  ]);
  return res.rows[0] ? toDestination(res.rows[0]) : null;
}

export async function listDestinations(userId: string): Promise<PublishDestination[]> {
  const res = await pool.query<DestinationRow>(
    `SELECT * FROM publish_destinations WHERE user_id = $1 ORDER BY created_at, id`,
    [userId],
  );
  return res.rows.map(toDestination);
}
