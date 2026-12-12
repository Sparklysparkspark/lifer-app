// Recent checks on Identify, and the hub's word on them. A photo matched on the phone is
// provisional: at the next sync its vectors go to the hub, whose suggestion (with the photo's real
// region, the person's own photos) replaces the phone's. A species the person chose is never
// replaced; if the hub confidently disagrees, Identify says so once.
import { encodeFloat16, type SpeciesSuggestion } from "@lifer/shared";
import type { Db } from "../store/db";
import { getMeta, setMeta } from "../store/meta";
import { HubError } from "../sync/hubApi";

export const RECENT_KEY = "identifyRecent";
const KEEP = 8;

export interface Recent {
  scientificName: string;
  photoUri: string | null;
  /** The phone's own suggestion, not chosen by the person yet. */
  provisional?: boolean;
  /** Waiting for the hub's check: the phone's vectors (float16, base64) and the photo's time and place. */
  pending?: { vectors: string[]; modelVersion: string; takenAt: string | null; lat: number | null; lon: number | null };
  /** The hub's confident pick for a chosen species it disagrees with, until the person answers. */
  hubSuggests?: string | null;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Bytes to base64 without Buffer or btoa, which Hermes may lack. */
export function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? B64[n & 63] : "=";
  }
  return out;
}

/** A unit vector as the hub's wire form: little-endian float16, base64. */
export function vectorText(v: ArrayLike<number>): string {
  const half = encodeFloat16(v);
  const bytes = new Uint8Array(half.length * 2);
  half.forEach((h, i) => {
    bytes[2 * i] = h & 255;
    bytes[2 * i + 1] = h >> 8;
  });
  return toBase64(bytes);
}

export const loadChecks = async (db: Db): Promise<Recent[]> => (await getMeta<Recent[]>(db, RECENT_KEY)) ?? [];

const samePhoto = (a: Recent, b: Recent) =>
  a.photoUri ? a.photoUri === b.photoUri : !b.photoUri && a.scientificName === b.scientificName;

/** Remembers a check at the top of the recent list. A choice for the same photo keeps its pending
 *  hub check, and answers any disagreement. */
export async function rememberCheck(db: Db, r: Recent): Promise<void> {
  const list = await loadChecks(db);
  const prev = list.find((x) => samePhoto(r, x));
  const next: Recent = {
    ...r,
    pending: r.pending ?? prev?.pending,
    hubSuggests: r.provisional ? prev?.hubSuggests : null,
  };
  await setMeta(db, RECENT_KEY, [next, ...list.filter((x) => !samePhoto(r, x))].slice(0, KEEP));
}

/** The person kept their own pick: the note doesn't come back. */
export async function keepMine(db: Db, photoUri: string | null, scientificName: string): Promise<void> {
  const list = await loadChecks(db);
  await setMeta(
    db,
    RECENT_KEY,
    list.map((x) => (samePhoto({ photoUri, scientificName }, x) ? { ...x, hubSuggests: null } : x)),
  );
}

/**
 * Sends each check still waiting to the hub. A provisional one takes the hub's top pick; a chosen one
 * keeps its species and only notes a confident disagreement. A hub on another model drops the wait; an
 * unreachable, older or not yet ready hub keeps it for the next sync.
 */
export async function reconcileChecks(
  db: Db,
  api: { post<T>(path: string, body: unknown): Promise<T> },
): Promise<number> {
  const list = await loadChecks(db);
  let changed = 0;
  for (const c of list) {
    if (!c.pending) continue;
    let top: SpeciesSuggestion | undefined;
    try {
      const reply = await api.post<{ suggestions: SpeciesSuggestion[] }>("/companion/v1/suggest", c.pending);
      top = reply.suggestions[0];
    } catch (e) {
      // Unreachable, older, busy or failing for now, or locked out: tried again at the next sync.
      if (!(e instanceof HubError) || [401, 403, 404, 429].includes(e.status) || e.status >= 500) break;
    }
    // Answered (or refused for good): the check isn't sent again.
    const latest = await loadChecks(db);
    const at = latest.findIndex((x) => samePhoto(c, x));
    if (at < 0) continue;
    const x = { ...latest[at], pending: undefined };
    if (top && x.provisional) x.scientificName = top.scientific_name;
    else if (top && !x.provisional && top.confident && top.scientific_name !== x.scientificName)
      x.hubSuggests = top.scientific_name;
    latest[at] = x;
    await setMeta(db, RECENT_KEY, latest);
    changed++;
  }
  return changed;
}
