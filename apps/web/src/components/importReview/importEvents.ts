export interface FoundEvent {
  photoKeys: string[];
  venue: string | null;
  lat: number | null;
  lon: number | null;
  sport: string | null;
  teams: Array<{ teamId: string; side: string | null; name: string }>;
}

export interface EventDraft {
  /** The first photo's key: the draft's identity while the user edits. */
  key: string;
  keys: string[];
  from: string;
  to: string;
  venue: string | null;
  lat: number | null;
  lon: number | null;
  sport: string | null;
  teams: FoundEvent["teams"];
}

/** The events the answer proposed, with the user's cuts (split at a photo) and joins (merge with the
 *  one before) applied over them. `photos` are the batch's photos with a time. */
export function draftEvents(
  photos: Array<{ key: string; takenAt: string }>,
  found: FoundEvent[],
  cuts: ReadonlySet<string>,
  joins: ReadonlySet<string>,
): EventDraft[] {
  const owner = new Map<string, FoundEvent>();
  for (const e of found) for (const k of e.photoKeys) owner.set(k, e);
  const order = photos.filter((p) => owner.has(p.key)).sort((a, b) => Date.parse(a.takenAt) - Date.parse(b.takenAt));
  const time = new Map(order.map((p) => [p.key, p.takenAt]));
  const starts = new Set<string>();
  let previous: FoundEvent | undefined;
  for (const [i, p] of order.entries()) {
    const e = owner.get(p.key)!;
    if (i === 0 || e !== previous || cuts.has(p.key)) starts.add(p.key);
    previous = e;
  }
  for (const k of joins) starts.delete(k);
  const out: EventDraft[] = [];
  for (const p of order) {
    if (starts.has(p.key) || out.length === 0) {
      const e = owner.get(p.key)!;
      out.push({ key: p.key, keys: [], from: p.takenAt, to: p.takenAt, ...pick(e) });
    }
    const d = out[out.length - 1];
    d.keys.push(p.key);
    d.to = time.get(p.key)!;
  }
  return out;
}

function pick(e: FoundEvent) {
  return { venue: e.venue, lat: e.lat, lon: e.lon, sport: e.sport, teams: e.teams };
}
