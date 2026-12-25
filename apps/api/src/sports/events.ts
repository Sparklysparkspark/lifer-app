// Sports events and seasons: a Sports event is a trip of kind 'event' with a sports_events row
// beside it (migration 271). These read and write that row, its teams and the seasons.
import type { Pool, PoolClient } from "pg";
import { SPORTS, type EventTeam, type Season, type SportsEvent } from "@lifer/shared";
import { capturesFor } from "../lib/modes.js";
import { BEST_PHOTO_ORDER, rawPreviewOf } from "../lib/bestPhotoOrder.js";

type Db = Pool | PoolClient;

export interface EventFacts {
  sport: string;
  seasonId?: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
  venue?: string | null;
  lat?: number | null;
  lon?: number | null;
  score?: string | null;
  teams?: Array<{ teamId: string; side: "home" | "away" | null }>;
}

export interface EventRow extends SportsEvent {
  name: string;
  date: string | null;
  teams: Array<Omit<EventTeam, "tripId"> & { name: string }>;
  photoCount: number;
  firstTakenAt: string | null;
  lastTakenAt: string | null;
  coverPhotoId: string | null;
}

const CC_ORDER = BEST_PHOTO_ORDER.replaceAll("c.", "cc.");
const SPORTS_PHOTOS = capturesFor(["sports"]);

// The day an event is on: its trip's date, which is the local day (starts_at is an instant, so a
// UTC cut of it moves an evening game in the Americas to the next day).
export const EVENT_DATE = `COALESCE(t.start_date, (se.starts_at AT TIME ZONE 'UTC')::date)`;

/** The teams of event `se`, home first, as JSON. */
export const EVENT_TEAMS = `COALESCE((SELECT json_agg(json_build_object('teamId', et.team_id, 'side', et.side, 'name', tm.name)
                                      ORDER BY CASE et.side WHEN 'home' THEN 0 WHEN 'away' THEN 1 ELSE 2 END, tm.name)
                        FROM event_teams et JOIN teams tm ON tm.id = et.team_id WHERE et.trip_id = se.trip_id),
                     '[]')`;

/** One query for a page of events or one event; `where` filters `se`, `t` with `$1` the user id. */
export function eventsQuery(where: string, tail = ""): string {
  return `SELECT se.trip_id, t.name, ${EVENT_DATE}::text AS date, se.sport, se.season_id,
            se.starts_at, se.ends_at, se.venue, se.lat::float8 AS lat, se.lon::float8 AS lon, se.score,
            ${EVENT_TEAMS} AS teams,
            agg.photo_count, agg.first_taken, agg.last_taken, cover.current_photo_id AS cover_photo_id,
            count(*) OVER () AS total
       FROM sports_events se
       JOIN trips t ON t.id = se.trip_id
       CROSS JOIN LATERAL (
         SELECT count(*) AS photo_count, min(c.taken_at) AS first_taken, max(c.taken_at) AS last_taken
           FROM ${SPORTS_PHOTOS} c WHERE c.trip_id = se.trip_id
       ) agg
       LEFT JOIN LATERAL (
         SELECT cc.current_photo_id FROM ${SPORTS_PHOTOS} cc
          WHERE cc.trip_id = se.trip_id AND cc.current_photo_id IS NOT NULL
          ORDER BY (cc.id = t.cover_capture_id) DESC, ${rawPreviewOf("cc")}, ${CC_ORDER}
          LIMIT 1
       ) cover ON true
      WHERE se.user_id = $1 AND ${where}
      ${tail}`;
}

interface DbEventRow {
  trip_id: string;
  name: string;
  date: string | null;
  sport: string;
  season_id: string | null;
  starts_at: Date | null;
  ends_at: Date | null;
  venue: string | null;
  lat: number | null;
  lon: number | null;
  score: string | null;
  teams: EventRow["teams"];
  photo_count: string;
  first_taken: Date | null;
  last_taken: Date | null;
  cover_photo_id: string | null;
  total: string;
}

export function toEvent(r: DbEventRow): EventRow {
  return {
    tripId: r.trip_id,
    name: r.name,
    date: r.date,
    sport: r.sport,
    seasonId: r.season_id,
    startsAt: r.starts_at?.toISOString() ?? null,
    endsAt: r.ends_at?.toISOString() ?? null,
    venue: r.venue,
    lat: r.lat,
    lon: r.lon,
    score: r.score,
    teams: r.teams,
    photoCount: Number(r.photo_count),
    firstTakenAt: r.first_taken?.toISOString() ?? null,
    lastTakenAt: r.last_taken?.toISOString() ?? null,
    coverPhotoId: r.cover_photo_id,
  };
}

export async function readEvent(db: Db, userId: string, tripId: string): Promise<EventRow | null> {
  const res = await db.query<DbEventRow>(eventsQuery("se.trip_id = $2"), [userId, tripId]);
  return res.rows[0] ? toEvent(res.rows[0]) : null;
}

/** The season an event on `date` (YYYY-MM-DD) belongs to: the sport's season whose dates hold it,
 *  else the sport's season for that calendar year, made if needed (open decision 4) and named
 *  "<year> <Sport>" when the account has events in another sport. */
export async function pickSeason(db: Db, userId: string, sport: string, date: string): Promise<string> {
  const held = await db.query<{ id: string }>(
    `SELECT id FROM seasons
      WHERE user_id = $1 AND sport = $2 AND starts_on <= $3::date AND (ends_on IS NULL OR ends_on >= $3::date)
      ORDER BY starts_on DESC, id LIMIT 1`,
    [userId, sport, date],
  );
  if (held.rows[0]) return held.rows[0].id;
  const year = date.slice(0, 4);
  // With events in another sport too, the sport goes in the name so the two don't share a folder.
  const others = await db.query(`SELECT 1 FROM sports_events WHERE user_id = $1 AND sport <> $2 LIMIT 1`, [
    userId,
    sport,
  ]);
  const label = SPORTS.find((s) => s.id === sport)?.name ?? sport;
  const res = await db.query<{ id: string }>(
    `WITH made AS (
       INSERT INTO seasons (user_id, sport, name, starts_on, ends_on)
       VALUES ($1, $2, $4, make_date($3::int, 1, 1), make_date($3::int, 12, 31))
       ON CONFLICT (user_id, sport, lower(name)) DO NOTHING RETURNING id)
     SELECT id FROM made UNION ALL
     SELECT id FROM seasons WHERE user_id = $1 AND sport = $2 AND lower(name) = lower($4)
     LIMIT 1`,
    [userId, sport, year, others.rowCount ? `${year} ${label}` : year],
  );
  return res.rows[0].id;
}

/** Replaces an event's teams; ids that aren't the user's teams are left out. */
export async function setEventTeams(db: Db, userId: string, tripId: string, teams: EventFacts["teams"] & object) {
  await db.query(`DELETE FROM event_teams WHERE trip_id = $1 AND user_id = $2 AND NOT (team_id = ANY($3::uuid[]))`, [
    tripId,
    userId,
    teams.map((t) => t.teamId),
  ]);
  if (teams.length === 0) return;
  await db.query(
    `INSERT INTO event_teams (trip_id, team_id, user_id, side)
     SELECT $1, tm.id, $2, x.side FROM unnest($3::uuid[], $4::text[]) AS x(team_id, side)
       JOIN teams tm ON tm.id = x.team_id AND tm.user_id = $2
     ON CONFLICT (trip_id, team_id) DO UPDATE SET side = EXCLUDED.side
       WHERE event_teams.side IS DISTINCT FROM EXCLUDED.side`,
    [tripId, userId, teams.map((t) => t.teamId), teams.map((t) => t.side)],
  );
}

/** True when the season is the user's. */
export async function ownsSeason(db: Db, userId: string, seasonId: string): Promise<boolean> {
  return !!(await db.query(`SELECT 1 FROM seasons WHERE id = $1 AND user_id = $2`, [seasonId, userId])).rowCount;
}

export function toSeason(r: {
  id: string;
  sport: string;
  name: string;
  starts_on: string | null;
  ends_on: string | null;
}): Season {
  return { id: r.id, sport: r.sport, name: r.name, startsOn: r.starts_on, endsOn: r.ends_on };
}
