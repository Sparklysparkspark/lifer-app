// An event's entry list (number, driver, team, car, class), read and written with Sports' roster
// parser, and typed codes: =46= on photos becomes Car|46 with that entry's driver, team and class.
import type { PoolClient } from "pg";
import { withTransaction } from "@lifer/core/db.js";
import { facetTag, facetValueProblem } from "@lifer/shared";
import { addTagsTx } from "../captures/tags.js";
import { formatRoster, parseRoster, type RosterFormat, type RosterProblem } from "../sports/rosterFiles.js";
import { fullName, loadSubjects, matchSubjects } from "./catalog.js";

type Db = Pick<PoolClient, "query">;

export interface Entry {
  number: string;
  player: string | null;
  team: string | null;
  car: string | null;
  class: string | null;
}
export type EntryProblem = { line: number; code: RosterProblem["code"] | "bad_value" };

/** The event, when it is one of the user's events. */
export async function ownsEvent(db: Db, userId: string, tripId: string): Promise<boolean> {
  const res = await db.query(`SELECT 1 FROM trips WHERE id = $1 AND user_id = $2 AND kind = 'event'`, [tripId, userId]);
  return res.rows.length > 0;
}

/** A file's entries and its problems by line. One number is one entry in an event, whatever its team. */
export function parseEntries(
  text: string,
  format: RosterFormat,
): { entries: (Entry & { line?: number })[]; problems: EntryProblem[] } {
  const parsed = parseRoster(text, format);
  const problems: EntryProblem[] = [...parsed.problems];
  const seen = new Set<string>();
  const entries: (Entry & { line?: number })[] = [];
  const or = (v: string | undefined) => v || null;
  for (const r of parsed.rows) {
    const line = r.line ?? 0;
    const key = r.number.toLowerCase();
    // Team and class become tag values; the car names a catalog entry, and has the same limits.
    const code = seen.has(key)
      ? "duplicate_number"
      : [r.team, r.car, r.class].some((v) => v && facetValueProblem(v))
        ? "bad_value"
        : null;
    if (code) {
      problems.push({ line, code });
      continue;
    }
    seen.add(key);
    entries.push({ number: r.number, player: r.name, team: or(r.team), car: or(r.car), class: or(r.class), line });
  }
  return { entries, problems: problems.sort((a, b) => a.line - b.line) };
}

/** The list in a file; the CSV carries every column, the code files the number and driver. */
export function formatEntries(entries: readonly Entry[], format: RosterFormat): string {
  const rows = entries.map((e) => ({
    number: e.number,
    name: e.player ?? "",
    team: e.team ?? "",
    season: "",
    car: e.car ?? "",
    class: e.class ?? "",
  }));
  return formatRoster(rows, format, ["number", "name", "team", "car", "class"]);
}

export async function listEntries(db: Db, tripId: string): Promise<Entry[]> {
  const res = await db.query<Entry>(
    `SELECT number, player, team, car, class FROM event_entries WHERE trip_id = $1
      ORDER BY (number ~ '^[0-9]+$') DESC, CASE WHEN number ~ '^[0-9]+$' THEN number::numeric END, number`,
    [tripId],
  );
  return res.rows;
}

/** Puts `entries` in place of the event's list. Callers check the event is the user's. */
export async function replaceEntries(db: Db, tripId: string, entries: readonly Entry[]): Promise<void> {
  await db.query(`DELETE FROM event_entries WHERE trip_id = $1`, [tripId]);
  if (entries.length > 0)
    await db.query(
      `INSERT INTO event_entries (trip_id, number, player, team, car, class)
       SELECT $1, e.number, e.player, e.team, e.car, e.class
         FROM jsonb_to_recordset($2::jsonb) AS e(number text, player text, team text, car text, class text)`,
      [tripId, JSON.stringify(entries)],
    );
}

const CAR_TAG = /^(Car|Car number)\|/;

/** Tags `number` onto photos: Car|<number> and, from each photo's event list, its driver, team and
 *  class. Across several photos (a burst, an event) it skips those with another car number. Returns
 *  each tag with the photos that lacked it (Undo takes it off those only), and the catalog entry the
 *  list's car names when all the photos' entries agree on one. */
export async function applyEntryCode(userId: string, captureIds: readonly string[], number: string) {
  const out = await withTransaction(async (db) => {
    const photos = (
      await db.query<{ id: string; tags: string[]; trip_id: string | null }>(
        `SELECT id, tags, trip_id FROM library_captures WHERE id = ANY($1::uuid[]) AND user_id = $2`,
        [captureIds, userId],
      )
    ).rows;
    const mine = `Car|${number}`.toLowerCase();
    const spread = photos.length > 1;
    const taking = photos.filter(
      (p) => !spread || !p.tags.some((t) => CAR_TAG.test(t) && t.replace(CAR_TAG, "Car|").toLowerCase() !== mine),
    );
    const entries = new Map(
      (
        await db.query<Entry & { trip_id: string }>(
          `SELECT e.trip_id, e.number, e.player, e.team, e.car, e.class FROM event_entries e JOIN trips t ON t.id = e.trip_id
            WHERE t.user_id = $1 AND e.trip_id = ANY($2::uuid[]) AND lower(e.number) = lower($3)`,
          [userId, [...new Set(taking.flatMap((p) => p.trip_id ?? []))], number],
        )
      ).rows.map((e) => [e.trip_id, e]),
    );
    const byTag = new Map<string, string[]>();
    for (const p of taking) {
      const e = p.trip_id ? entries.get(p.trip_id) : undefined;
      const tags = [
        facetTag("Car", e?.number ?? number),
        ...(e?.player ? [facetTag("Player", e.player)] : []),
        ...(e?.team ? [facetTag("Team", e.team)] : []),
        ...(e?.class ? [facetTag("Class", e.class)] : []),
      ];
      for (const tag of tags) if (!p.tags.includes(tag)) byTag.set(tag, [...(byTag.get(tag) ?? []), p.id]);
    }
    for (const [tag, ids] of byTag) await addTagsTx(db, userId, ids, [tag]);
    const cars = new Set(taking.map((p) => (p.trip_id && entries.get(p.trip_id)?.car) || null));
    return {
      tagged: taking.map((p) => p.id),
      skipped: photos.length - taking.length,
      added: [...byTag].map(([tag, ids]) => ({ tag, captureIds: ids })),
      car: cars.size === 1 ? [...cars][0] : null,
    };
  });
  let subject: { id: string; name: string } | null = null;
  if (out.car) {
    const subjects = await loadSubjects(userId);
    const found = matchSubjects(subjects, [out.car], []);
    const s = found.length === 1 ? subjects.find((x) => x.id === found[0]!.subjectId) : undefined;
    if (s) subject = { id: s.id, name: fullName(s, new Map(subjects.map((x) => [x.id, x]))) };
  }
  return { tagged: out.tagged, skipped: out.skipped, added: out.added, subject };
}
