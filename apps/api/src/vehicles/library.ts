// The Vehicles page's grouping and search, over the user's vehicle photos read once per request.
// Any attribute is an axis: the catalog (kind, make, model, variant), the year, the trip, and
// every tag facet ("Event|Le Mans" is the Event axis).
import { LEGACY_FACETS } from "@lifer/shared";
import { fullName, lineage, normalize, type Subject } from "./catalog.js";

export interface SubjectLink {
  subjectId: string;
  state: "suggested" | "confirmed" | "rejected";
  source: "folder" | "keyword" | "picture" | "user" | "app";
  confidence: number | null;
}

export interface VehicleRow {
  captureId: string;
  takenAt: string | null;
  tags: string[];
  tripId: string | null;
  tripName: string | null;
  tripKind: "trip" | "event" | null;
  subjects: SubjectLink[];
}

export type Axis = "kind" | "make" | "model" | "variant" | "year" | "trip" | `facet:${string}`;

export const isAxis = (s: string): s is Axis =>
  ["kind", "make", "model", "variant", "year", "trip"].includes(s) || (s.startsWith("facet:") && s.length > 6);

/** The subjects a photo counts under: its confirmed ones, else its suggestions (so a fresh import
 *  is grouped at once); never a rejected one. */
export function shownSubjects(row: VehicleRow): SubjectLink[] {
  const confirmed = row.subjects.filter((s) => s.state === "confirmed");
  return confirmed.length > 0 ? confirmed : row.subjects.filter((s) => s.state === "suggested");
}

/** "Event|Le Mans|Hypercar" is facet Event, value "Le Mans|Hypercar"; older keys read as today's. */
export function splitFacet(tag: string): { facet: string; value: string } | null {
  const at = tag.indexOf("|");
  if (at <= 0 || at >= tag.length - 1) return null;
  const facet = tag.slice(0, at);
  return { facet: LEGACY_FACETS[facet] ?? facet, value: tag.slice(at + 1) };
}

const LEVEL_DEPTH: Partial<Record<Axis, number>> = { make: 0, model: 1, variant: 2 };

/** A photo's values on an axis, as [key, label] pairs; none when it has no value there. */
export function axisValues(row: VehicleRow, axis: Axis, byId: ReadonlyMap<string, Subject>): Array<[string, string]> {
  if (axis === "year") return row.takenAt ? [[row.takenAt.slice(0, 4), row.takenAt.slice(0, 4)]] : [];
  if (axis === "trip") return row.tripId && row.tripName ? [[row.tripId, row.tripName]] : [];
  if (axis.startsWith("facet:")) {
    const facet = axis.slice(6);
    const values = row.tags.flatMap((t) => {
      const f = splitFacet(t);
      return f && f.facet === facet ? [[f.value, f.value] as [string, string]] : [];
    });
    // With no Event tag, the event the photo is in names it.
    if (values.length === 0 && facet === "Event" && row.tripKind === "event" && row.tripName)
      return [[row.tripName, row.tripName]];
    return values;
  }
  const out = new Map<string, string>();
  for (const link of shownSubjects(row)) {
    const subject = byId.get(link.subjectId);
    if (!subject) continue;
    if (axis === "kind") {
      out.set(subject.kind, subject.kind);
      continue;
    }
    // "Boeing 737", not "737": a model reads alone in a list of every make's models.
    const at = lineage(subject, byId)[LEVEL_DEPTH[axis]!];
    if (at) out.set(at.id, fullName(at, byId));
  }
  return [...out];
}

export interface Group {
  value: string;
  label: string;
  count: number;
  /** The first photo in it, newest first: the group's cover. */
  captureId: string;
}

// Photos with nothing on the axis, as one group at the end.
export const NONE = "none";

/** Rows by their values on `axis`, biggest first; a row with several values is in each. */
export function groupRows(rows: readonly VehicleRow[], axis: Axis, byId: ReadonlyMap<string, Subject>): Group[] {
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const values = axisValues(row, axis, byId);
    for (const [value, label] of values.length > 0 ? values : [[NONE, ""]]) {
      const g = groups.get(value);
      if (g) g.count++;
      else groups.set(value, { value, label, count: 1, captureId: row.captureId });
    }
  }
  return [...groups.values()].sort(
    (a, b) =>
      Number(a.value === NONE) - Number(b.value === NONE) ||
      b.count - a.count ||
      // Car 2 before Car 10.
      a.label.localeCompare(b.label, undefined, { numeric: true }),
  );
}

export const inGroup = (row: VehicleRow, axis: Axis, value: string, byId: ReadonlyMap<string, Subject>) => {
  const values = axisValues(row, axis, byId);
  return value === NONE ? values.length === 0 : values.some(([v]) => v === value);
};

// Words that only shape a description ("a car on a banked turn"): left to the picture.
const STOP_WORDS = new Set(["a", "an", "the", "on", "in", "at", "of", "with", "and"]);
const KIND_WORDS: Record<string, string[]> = {
  car: ["car", "cars", "auto", "automobile", "vehicle"],
  aircraft: ["aircraft", "airplane", "aeroplane", "plane", "jet", "helicopter"],
  boat: ["boat", "ship", "vessel"],
  train: ["train", "locomotive", "tram", "railway"],
};

/** Every word a photo can be found by: its subjects with their makes and synonyms, its kind, its
 *  facet values, and its trip. */
export function searchWords(row: VehicleRow, byId: ReadonlyMap<string, Subject>): string[] {
  const parts: string[] = [];
  for (const link of shownSubjects(row)) {
    const subject = byId.get(link.subjectId);
    if (!subject) continue;
    for (const s of lineage(subject, byId)) parts.push(s.name, ...s.synonyms);
    parts.push(...KIND_WORDS[subject.kind]);
  }
  for (const t of row.tags) parts.push(t.replace(/\|/g, " "));
  if (row.tripName) parts.push(row.tripName);
  return [...new Set(parts.flatMap((p) => normalize(p).split(" ")).filter(Boolean))];
}

/** Splits a query into the words the photos' names, facets and trips know (each must match, by
 *  prefix) and the rest, which describe the picture ("red", "banked turn"). */
export function splitQuery(
  q: string,
  rows: readonly VehicleRow[],
  byId: ReadonlyMap<string, Subject>,
): { words: string[]; picture: string } {
  const all = new Set(rows.flatMap((r) => searchWords(r, byId)));
  const known = (w: string) => [...all].some((x) => x.startsWith(w));
  const tokens = normalize(q).split(" ").filter(Boolean);
  const words = tokens.filter((t) => !STOP_WORDS.has(t) && t.length >= 2 && known(t));
  const rest = tokens.filter((t) => !words.includes(t));
  // A description made only of filler words describes nothing.
  return { words, picture: rest.every((t) => STOP_WORDS.has(t)) ? "" : rest.join(" ") };
}

export const matchesWords = (row: VehicleRow, words: readonly string[], byId: ReadonlyMap<string, Subject>) => {
  const mine = searchWords(row, byId);
  return words.every((w) => mine.some((x) => x.startsWith(w)));
};
