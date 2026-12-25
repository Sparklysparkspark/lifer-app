// Which trip a day's photos on the Import page clearly belong to, so the page can ask. Only asks:
// the user decides. A trip's span is its own dates widened to its photos, plus a day either side
// (photos carry no time zone). With GPS, the photos must also be where the trip was.

export const MARGIN_MS = 24 * 3600 * 1000;
/** Photos this close to one of the trip's own photos count as the same place. */
export const NEAR_KM = 100;
// A Sports event is matched by its hours and venue instead.
export const EVENT_MARGIN_MS = 30 * 60 * 1000;
export const EVENT_NEAR_KM = 2;
/** Splitting photos into new events: a gap this long starts one, and a group under
 *  EVENT_MIN_PHOTOS joins a neighbour this close in time. */
export const EVENT_GAP_MS = 90 * 60 * 1000;
export const EVENT_MIN_PHOTOS = 10;
export const EVENT_JOIN_MS = 3 * 3600 * 1000;

export interface Point {
  lat: number;
  lon: number;
}

export interface ImportGroup {
  times: Date[];
  points: Point[];
  /** The regions the photos' GPS falls in, with every region containing them. */
  regionIds: string[];
}

export interface TripFacts {
  id: string;
  /** "event": a Sports event (a sports_events row), matched by its hours and venue. */
  kind?: "trip" | "event";
  startsAt?: Date | null;
  endsAt?: Date | null;
  venue?: Point | null;
  startDate: string | null;
  endDate: string | null;
  firstTaken: Date | null;
  lastTaken: Date | null;
  /** The trip's own region and its photos' regions. */
  regionIds: string[];
  points: Point[];
}

const day = (d: string) => new Date(`${d}T00:00:00Z`).getTime();

/** The trip's span without the margin, or null when it has neither dates nor photos. An open trip
 *  (no end date) runs until now. */
export function tripSpan(t: TripFacts, now: Date): { from: number; to: number } | null {
  // A Sports event's own hours win over its day.
  const startsAt = t.kind === "event" ? t.startsAt : null;
  const endsAt = t.kind === "event" ? t.endsAt : null;
  const starts = [
    startsAt ? startsAt.getTime() : t.startDate ? day(t.startDate) : null,
    t.firstTaken?.getTime() ?? null,
  ].filter((n): n is number => n != null);
  const ends = [
    endsAt ? endsAt.getTime() : t.endDate ? day(t.endDate) + MARGIN_MS : null,
    t.lastTaken?.getTime() ?? null,
    t.startDate && !t.endDate ? now.getTime() : null,
  ].filter((n): n is number => n != null);
  if (starts.length === 0 || ends.length === 0) return null;
  return { from: Math.min(...starts), to: Math.max(...ends) };
}

export function distanceKm(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function fitsTrip(g: ImportGroup, t: TripFacts, now: Date): boolean {
  const span = tripSpan(t, now);
  if (!span || g.times.length === 0) return false;
  const margin = t.kind === "event" ? EVENT_MARGIN_MS : MARGIN_MS;
  if (!g.times.every((d) => d.getTime() >= span.from - margin && d.getTime() <= span.to + margin)) return false;
  if (t.kind === "event") {
    // A region is far bigger than a ground, so only the venue and the event's photos count.
    const places = t.venue ? [t.venue, ...t.points] : t.points;
    if (g.points.length === 0 || places.length === 0) return true;
    return g.points.some((p) => places.some((q) => distanceKm(p, q) <= EVENT_NEAR_KM));
  }
  // A trip with no place known can only be judged by date.
  if (g.points.length === 0 || (t.regionIds.length === 0 && t.points.length === 0)) return true;
  if (g.regionIds.some((r) => t.regionIds.includes(r))) return true;
  return g.points.some((p) => t.points.some((q) => distanceKm(p, q) <= NEAR_KM));
}

/** The trips to offer: with GPS one or two that fit, by date alone only a single one. Anything
 *  less clear offers nothing. */
export function tripsToOffer(g: ImportGroup, trips: TripFacts[], now: Date): TripFacts[] {
  const fit = trips.filter((t) => fitsTrip(g, t, now));
  const most = g.points.length > 0 ? 2 : 1;
  return fit.length <= most ? fit : [];
}

export interface EventPhoto {
  at: Date;
  point?: Point | null;
}

/** Photos in time order, split into events: a new one starts at a gap over EVENT_GAP_MS or a GPS
 *  jump over EVENT_NEAR_KM, then a group under EVENT_MIN_PHOTOS joins its nearer neighbour within
 *  EVENT_JOIN_MS, smallest first. */
export function splitIntoEvents<T extends EventPhoto>(photos: T[]): T[][] {
  const groups: T[][] = [];
  let last: Point | null = null;
  for (const p of [...photos].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const g = groups.at(-1);
    const pause = g ? p.at.getTime() - g.at(-1)!.at.getTime() : Infinity;
    const jump = !!p.point && !!last && distanceKm(p.point, last) > EVENT_NEAR_KM;
    if (!g || pause > EVENT_GAP_MS || jump) {
      groups.push([p]);
      last = p.point ?? null;
    } else {
      g.push(p);
      last = p.point ?? last;
    }
  }
  // The gap between group i and the next.
  const gap = (i: number) => groups[i + 1]![0]!.at.getTime() - groups[i]!.at(-1)!.at.getTime();
  const before = (i: number) => (i > 0 ? gap(i - 1) : Infinity);
  const after = (i: number) => (i + 1 < groups.length ? gap(i) : Infinity);
  for (;;) {
    let small = -1;
    groups.forEach((g, i) => {
      if (g.length < EVENT_MIN_PHOTOS && Math.min(before(i), after(i)) <= EVENT_JOIN_MS)
        if (small < 0 || g.length < groups[small]!.length) small = i;
    });
    if (small < 0) return groups;
    const at = before(small) <= after(small) ? small - 1 : small;
    groups.splice(at, 2, [...groups[at]!, ...groups[at + 1]!]);
  }
}

/** Sports photos about to be imported, with `offsetMs` (the camera clock fix) added to their times:
 *  those fitting exactly one existing Sports event, by event id, and the rest split into new events. */
export function suggestEvents<T extends EventPhoto>(
  photos: T[],
  trips: TripFacts[],
  now: Date,
  offsetMs = 0,
): { matched: Map<string, T[]>; fresh: T[][] } {
  const events = trips.flatMap((t) => {
    const span = t.kind === "event" ? tripSpan(t, now) : null;
    return span ? [{ t, span }] : [];
  });
  const matched = new Map<string, T[]>();
  const rest: T[] = [];
  for (const photo of photos) {
    const p = { ...photo, at: new Date(photo.at.getTime() + offsetMs) };
    const at = p.at.getTime();
    const g = { times: [p.at], points: p.point ? [p.point] : [], regionIds: [] };
    const fit = events.filter(
      (e) => at >= e.span.from - EVENT_MARGIN_MS && at <= e.span.to + EVENT_MARGIN_MS && fitsTrip(g, e.t, now),
    );
    if (fit.length !== 1) rest.push(p);
    else if (matched.has(fit[0]!.t.id)) matched.get(fit[0]!.t.id)!.push(p);
    else matched.set(fit[0]!.t.id, [p]);
  }
  return { matched, fresh: splitIntoEvents(rest) };
}
