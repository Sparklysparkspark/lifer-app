// Teams and players reach photos as facet tags (Team|Lions, Player|Sam Lee, Number|23); these tables
// add the roster behind them. Every write that changes a name changes its tag in the same
// transaction, so tags and tables never drift. Callers write the photos' files afterwards.
import type { PoolClient } from "pg";
import { facetTag, facetValueProblem } from "@lifer/shared";
import { addTagsTx, deleteTagTx, renameTagTx } from "../captures/tags.js";
import { USER_SOURCE } from "../captures/tagSources.js";
import { parseRoster, type RosterFormat, type RosterRow } from "./rosterFiles.js";

type Db = Pick<PoolClient, "query">;

export interface TeamRow {
  id: string;
  sport: string;
  name: string;
  shortName: string | null;
}
export interface RosterLine {
  id: string;
  teamId: string;
  playerId: string;
  name: string;
  seasonId: string | null;
  number: string | null;
  position: string | null;
}
/** What a delete took away, so Undo can put it back. */
export interface Removed {
  name: string;
  sport?: string;
  shortName?: string | null;
  roster: {
    teamId: string;
    playerId: string;
    seasonId: string | null;
    number: string | null;
    position: string | null;
  }[];
  captureIds: string[];
}
/** Tags an apply added to each photo (none it already had), for Undo. */
export interface Applied {
  captureId: string;
  tags: string[];
}

const TEAM_COLS = `id, sport, name, short_name AS "shortName"`;
const ROSTER_COLS = `r.id, r.team_id AS "teamId", r.player_id AS "playerId", p.name, r.season_id AS "seasonId", r.number, r.position`;
const SAME_SLOT = `(team_id, player_id, COALESCE(season_id, '00000000-0000-0000-0000-000000000000'))`;

export class NameTaken extends Error {}

async function nameTaken(db: Db, table: "teams" | "players", userId: string, name: string, except?: string) {
  const res = await db.query(
    `SELECT 1 FROM ${table} WHERE user_id = $1 AND lower(name) = lower($2) AND id IS DISTINCT FROM $3`,
    [userId, name, except ?? null],
  );
  // One tag per name, so two teams (or players) with one name would share their photos.
  if (res.rows.length > 0) throw new NameTaken();
}

/** A name for a second player called `name`, for the user to edit: "Name (Team)", else "(Number)",
 *  else "(Season)", the first that's free and can be a tag. Null when none is. */
export async function distinctNames(
  db: Db,
  userId: string,
  wants: { name: string; team?: string | null; number?: string | null; season?: string | null }[],
): Promise<(string | null)[]> {
  const options = wants.map((w) =>
    [w.team, w.number, w.season]
      .filter((x): x is string => !!x)
      .map((x) => `${w.name} (${x})`)
      .filter((n) => !facetValueProblem(n)),
  );
  const taken = new Set(
    (
      await db.query<{ key: string }>(
        `SELECT lower(name) AS key FROM players WHERE user_id = $1 AND lower(name) = ANY($2::text[])`,
        [userId, options.flat().map((n) => n.toLowerCase())],
      )
    ).rows.map((r) => r.key),
  );
  return options.map((o) => o.find((n) => !taken.has(n.toLowerCase())) ?? null);
}

/** distinctNames for one player at a roster place; a player id means their latest place. */
export async function suggestPlayerName(
  db: Db,
  userId: string,
  name: string,
  at: string | { teamId: string; number: string | null; seasonId: string | null } | undefined,
): Promise<string | null> {
  const place =
    typeof at === "string"
      ? (
          await db.query<{ teamId: string; number: string | null; seasonId: string | null }>(
            `SELECT team_id AS "teamId", number, season_id AS "seasonId" FROM roster
              WHERE player_id = $1 AND user_id = $2 ORDER BY updated_at DESC LIMIT 1`,
            [at, userId],
          )
        ).rows[0]
      : at;
  if (!place) return null;
  const res = await db.query<{ team: string; season: string | null }>(
    `SELECT t.name AS team, s.name AS season FROM teams t
       LEFT JOIN seasons s ON s.id = $3 AND s.user_id = $1
      WHERE t.id = $2 AND t.user_id = $1`,
    [userId, place.teamId, place.seasonId],
  );
  const names = res.rows[0];
  return names ? (await distinctNames(db, userId, [{ name, number: place.number, ...names }]))[0]! : null;
}

/** True when the team (and the season, when given) are the user's. */
export async function ownsTeam(db: Db, userId: string, teamId: string, seasonId?: string | null): Promise<boolean> {
  const res = await db.query(
    `SELECT 1 FROM teams t WHERE t.id = $1 AND t.user_id = $2
        AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM seasons s WHERE s.id = $3 AND s.user_id = $2))`,
    [teamId, userId, seasonId ?? null],
  );
  return res.rows.length > 0;
}

export async function listTeams(db: Db, userId: string): Promise<TeamRow[]> {
  const res = await db.query<TeamRow>(`SELECT ${TEAM_COLS} FROM teams WHERE user_id = $1 ORDER BY lower(name), id`, [
    userId,
  ]);
  return res.rows;
}

export async function createTeam(
  db: Db,
  userId: string,
  t: { sport: string; name: string; shortName?: string | null },
): Promise<TeamRow> {
  await nameTaken(db, "teams", userId, t.name);
  const res = await db.query<TeamRow>(
    `INSERT INTO teams (user_id, sport, name, short_name) VALUES ($1, $2, $3, $4) RETURNING ${TEAM_COLS}`,
    [userId, t.sport, t.name, t.shortName ?? null],
  );
  return res.rows[0]!;
}

/** Null when the team isn't the user's. Returns the photos whose tags changed too. */
export async function updateTeam(
  db: Db,
  userId: string,
  id: string,
  t: { sport?: string; name?: string; shortName?: string | null },
): Promise<{ team: TeamRow; captureIds: string[] } | null> {
  const old = await db.query<TeamRow>(`SELECT ${TEAM_COLS} FROM teams WHERE id = $1 AND user_id = $2 FOR UPDATE`, [
    id,
    userId,
  ]);
  if (!old.rows[0]) return null;
  if (t.name !== undefined && t.name !== old.rows[0].name) await nameTaken(db, "teams", userId, t.name, id);
  const res = await db.query<TeamRow>(
    `UPDATE teams SET sport = COALESCE($3, sport), name = COALESCE($4, name),
            short_name = CASE WHEN $5 THEN $6 ELSE short_name END
      WHERE id = $1 AND user_id = $2 RETURNING ${TEAM_COLS}`,
    [id, userId, t.sport ?? null, t.name ?? null, t.shortName !== undefined, t.shortName ?? null],
  );
  const team = res.rows[0]!;
  const captureIds =
    team.name === old.rows[0].name
      ? []
      : await renameTagTx(db, userId, facetTag("Team", old.rows[0].name), facetTag("Team", team.name));
  return { team, captureIds };
}

/** Deletes the team, its roster places and its tag; players keep theirs. Null when not the user's. */
export async function deleteTeam(db: Db, userId: string, id: string): Promise<Removed | null> {
  const team = await db.query<TeamRow>(`SELECT ${TEAM_COLS} FROM teams WHERE id = $1 AND user_id = $2 FOR UPDATE`, [
    id,
    userId,
  ]);
  const t = team.rows[0];
  if (!t) return null;
  const roster = await db.query<Removed["roster"][number]>(
    `SELECT team_id AS "teamId", player_id AS "playerId", season_id AS "seasonId", number, position
       FROM roster WHERE team_id = $1 ORDER BY id`,
    [id],
  );
  const captureIds = await deleteTagTx(db, userId, facetTag("Team", t.name));
  await db.query(`DELETE FROM teams WHERE id = $1`, [id]);
  return { name: t.name, sport: t.sport, shortName: t.shortName, roster: roster.rows, captureIds };
}

export async function listPlayers(db: Db, userId: string): Promise<{ id: string; name: string }[]> {
  // A Player| tag from a file or an app with no player yet becomes one (tags win), once per name.
  await db.query(`SELECT pg_advisory_xact_lock(hashtext('sports-players:' || $1))`, [userId]);
  await db.query(
    `INSERT INTO players (user_id, name)
     SELECT $1, n FROM (SELECT DISTINCT ON (lower(substr(t, 8))) substr(t, 8) AS n FROM captures_all c, unnest(c.tags) t
                         WHERE c.user_id = $1 AND c.deleted_at IS NULL AND t ~ '^Player[|][^|]{1,200}$'
                         ORDER BY lower(substr(t, 8)), substr(t, 8)) x
      WHERE NOT EXISTS (SELECT 1 FROM players p WHERE p.user_id = $1 AND lower(p.name) = lower(x.n))`,
    [userId],
  );
  const res = await db.query<{ id: string; name: string }>(
    `SELECT id, name FROM players WHERE user_id = $1 ORDER BY lower(name), id`,
    [userId],
  );
  return res.rows;
}

/** One player: their roster places, newest season first, and the events their photos are in. */
export async function playerDetail(db: Db, userId: string, id: string) {
  const player = (
    await db.query<{ id: string; name: string }>(`SELECT id, name FROM players WHERE id = $1 AND user_id = $2`, [
      id,
      userId,
    ])
  ).rows[0];
  if (!player) return null;
  const places = await db.query(
    `SELECT r.team_id AS "teamId", t.name AS team, r.season_id AS "seasonId", s.name AS season, r.number, r.position
       FROM roster r JOIN teams t ON t.id = r.team_id LEFT JOIN seasons s ON s.id = r.season_id
      WHERE r.player_id = $1 AND r.user_id = $2
      ORDER BY s.starts_on DESC NULLS LAST, lower(s.name), lower(t.name)`,
    [id, userId],
  );
  const tag = [facetTag("Player", player.name)];
  const events = await db.query(
    `SELECT se.trip_id AS "tripId", se.season_id AS "seasonId", count(*)::int AS "photoCount"
       FROM library_captures c JOIN sports_events se ON se.trip_id = c.trip_id
      WHERE c.user_id = $1 AND c.tags @> $2::text[] GROUP BY 1, 2`,
    [userId, tag],
  );
  const total = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM library_captures WHERE user_id = $1 AND tags @> $2::text[]`,
    [userId, tag],
  );
  return { player, photoCount: total.rows[0]!.n, places: places.rows, events: events.rows };
}

export async function renamePlayer(
  db: Db,
  userId: string,
  id: string,
  name: string,
): Promise<{ player: { id: string; name: string }; captureIds: string[] } | null> {
  const old = await db.query<{ name: string }>(`SELECT name FROM players WHERE id = $1 AND user_id = $2 FOR UPDATE`, [
    id,
    userId,
  ]);
  if (!old.rows[0]) return null;
  if (old.rows[0].name === name) return { player: { id, name }, captureIds: [] };
  await nameTaken(db, "players", userId, name, id);
  await db.query(`UPDATE players SET name = $2 WHERE id = $1`, [id, name]);
  const captureIds = await renameTagTx(db, userId, facetTag("Player", old.rows[0].name), facetTag("Player", name));
  return { player: { id, name }, captureIds };
}

/** Deletes the player, their roster places and their Player| tag. Number| tags stay: a number
 *  is what the photo shows. Null when not the user's. */
export async function deletePlayer(db: Db, userId: string, id: string): Promise<Removed | null> {
  const old = await db.query<{ name: string }>(`SELECT name FROM players WHERE id = $1 AND user_id = $2 FOR UPDATE`, [
    id,
    userId,
  ]);
  if (!old.rows[0]) return null;
  const roster = await db.query<Removed["roster"][number]>(
    `SELECT team_id AS "teamId", player_id AS "playerId", season_id AS "seasonId", number, position
       FROM roster WHERE player_id = $1 ORDER BY id`,
    [id],
  );
  const captureIds = await deleteTagTx(db, userId, facetTag("Player", old.rows[0].name));
  await db.query(`DELETE FROM players WHERE id = $1`, [id]);
  return { name: old.rows[0].name, roster: roster.rows, captureIds };
}

/** Undo of a delete: the team or player comes back (a new id, as the old one's delete may have
 *  synced), with the roster places whose other side still exists and its tag on the photos. */
export async function restore(
  db: Db,
  userId: string,
  kind: "team" | "player",
  r: Removed,
): Promise<{ id: string; captureIds: string[] }> {
  let id: string;
  if (kind === "team")
    id = (await createTeam(db, userId, { sport: r.sport ?? "other", name: r.name, shortName: r.shortName })).id;
  else {
    await nameTaken(db, "players", userId, r.name);
    id = (
      await db.query<{ id: string }>(`INSERT INTO players (user_id, name) VALUES ($1, $2) RETURNING id`, [
        userId,
        r.name,
      ])
    ).rows[0]!.id;
  }
  await db.query(
    `INSERT INTO roster (user_id, team_id, player_id, season_id, number, position)
     SELECT $1, CASE WHEN $3 THEN $2 ELSE v."teamId" END, CASE WHEN $3 THEN v."playerId" ELSE $2 END,
            v."seasonId", v.number, v.position
       FROM jsonb_to_recordset($4::jsonb) AS v("teamId" uuid, "playerId" uuid, "seasonId" uuid, number text, position text)
      WHERE EXISTS (SELECT 1 FROM teams t WHERE t.id = CASE WHEN $3 THEN $2 ELSE v."teamId" END AND t.user_id = $1)
        AND EXISTS (SELECT 1 FROM players p WHERE p.id = CASE WHEN $3 THEN v."playerId" ELSE $2 END AND p.user_id = $1)
        AND (v."seasonId" IS NULL OR EXISTS (SELECT 1 FROM seasons s WHERE s.id = v."seasonId" AND s.user_id = $1))
     ON CONFLICT ${SAME_SLOT} DO NOTHING`,
    [userId, id, kind === "team", JSON.stringify(r.roster)],
  );
  const tag = facetTag(kind === "team" ? "Team" : "Player", r.name);
  const captureIds = await addTagsTx(db, userId, r.captureIds, [tag]);
  return { id, captureIds };
}

export async function rosterOf(db: Db, userId: string, teamId: string, seasonId?: string | null) {
  const res = await db.query<RosterLine>(
    `SELECT ${ROSTER_COLS} FROM roster r JOIN players p ON p.id = r.player_id
      WHERE r.team_id = $1 AND r.user_id = $2 AND ($3::boolean OR r.season_id IS NOT DISTINCT FROM $4)`,
    [teamId, userId, seasonId === undefined, seasonId ?? null],
  );
  // Number order (2 before 10), which is how a printed roster reads.
  return res.rows.sort(
    (a, b) => (a.number ?? "").localeCompare(b.number ?? "", "en", { numeric: true }) || a.name.localeCompare(b.name),
  );
}

/** The user's players with these names, created where missing; one per name, a player already on
 *  this team first. */
async function playersNamed(db: Db, userId: string, teamId: string, names: string[]): Promise<Map<string, string>> {
  await db.query(`SELECT pg_advisory_xact_lock(hashtext('sports-players:' || $1))`, [userId]);
  await db.query(
    `INSERT INTO players (user_id, name)
     SELECT $1, n FROM (SELECT DISTINCT ON (lower(n)) n FROM unnest($2::text[]) n) x
      WHERE NOT EXISTS (SELECT 1 FROM players p WHERE p.user_id = $1 AND lower(p.name) = lower(x.n))`,
    [userId, names],
  );
  const res = await db.query<{ id: string; key: string }>(
    `SELECT DISTINCT ON (lower(p.name)) p.id, lower(p.name) AS key FROM players p
      WHERE p.user_id = $1 AND lower(p.name) = ANY(SELECT lower(n) FROM unnest($2::text[]) n)
      ORDER BY lower(p.name), EXISTS (SELECT 1 FROM roster r WHERE r.player_id = p.id AND r.team_id = $3) DESC, p.created_at`,
    [userId, names, teamId],
  );
  return new Map(res.rows.map((r) => [r.key, r.id]));
}

/** Adds or updates one roster place; the player is found or created by name. */
export async function putRosterLine(
  db: Db,
  userId: string,
  teamId: string,
  line: { name: string; number?: string | null; position?: string | null; seasonId?: string | null },
): Promise<RosterLine> {
  const playerId = (await playersNamed(db, userId, teamId, [line.name])).get(line.name.toLowerCase())!;
  const res = await db.query<{ id: string }>(
    `INSERT INTO roster (user_id, team_id, player_id, season_id, number, position) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT ${SAME_SLOT} DO UPDATE SET number = EXCLUDED.number, position = EXCLUDED.position RETURNING id`,
    [userId, teamId, playerId, line.seasonId ?? null, line.number ?? null, line.position ?? null],
  );
  const out = await db.query<RosterLine>(
    `SELECT ${ROSTER_COLS} FROM roster r JOIN players p ON p.id = r.player_id WHERE r.id = $1`,
    [res.rows[0]!.id],
  );
  return out.rows[0]!;
}

/** Saves a roster file's lines for one team and season (merged: places not in the file stay).
 *  `team` picks one team's lines from a file naming several. */
export async function importRoster(
  db: Db,
  userId: string,
  teamId: string,
  seasonId: string | null,
  text: string,
  format: RosterFormat,
  team?: string,
): Promise<{ saved: number } | { error: "file" | "team" }> {
  const parsed = parseRoster(text, format);
  if (parsed.problems.some((p) => p.line === 0 || p.code === "bad_header")) return { error: "file" };
  if (parsed.teams.length > 1 && !(team && parsed.teams.includes(team))) return { error: "team" };
  const byName = new Map<string, RosterRow>();
  for (const r of parsed.rows)
    if ((parsed.teams.length <= 1 || !r.team || r.team === team) && !byName.has(r.name.toLowerCase()))
      byName.set(r.name.toLowerCase(), r);
  const rows = [...byName.values()];
  if (rows.length === 0) return { saved: 0 };
  const ids = await playersNamed(
    db,
    userId,
    teamId,
    rows.map((r) => r.name),
  );
  // Position isn't in the files, so a place already there keeps it.
  const res = await db.query(
    `INSERT INTO roster (user_id, team_id, player_id, season_id, number)
     SELECT $1, $2, v.player, $3, v.number FROM jsonb_to_recordset($4::jsonb) AS v(player uuid, number text)
     ON CONFLICT ${SAME_SLOT} DO UPDATE SET number = EXCLUDED.number WHERE roster.number IS DISTINCT FROM EXCLUDED.number`,
    [
      userId,
      teamId,
      seasonId,
      JSON.stringify(rows.map((r) => ({ player: ids.get(r.name.toLowerCase()), number: r.number }))),
    ],
  );
  return { saved: res.rowCount ?? 0 };
}

export interface RosterClash {
  line: number;
  code: "name_taken" | "number_taken";
  suggestion?: string | null;
}

/** Roster file rows worth a look before saving, by line: a name only another team's player has
 *  (`name_taken`, with a distinct name to offer), or a number another player wears on this team
 *  that season (`number_taken`). Saving still goes ahead: the user decides. */
export async function rosterClashes(
  db: Db,
  userId: string,
  teamId: string,
  seasonId: string | null,
  rows: RosterRow[],
): Promise<RosterClash[]> {
  if (rows.length === 0) return [];
  const shared = await db.query<{ key: string }>(
    `SELECT lower(p.name) AS key FROM players p JOIN roster r ON r.player_id = p.id
      WHERE p.user_id = $1 AND lower(p.name) = ANY($2::text[])
      GROUP BY 1 HAVING NOT bool_or(r.team_id = $3)`,
    [userId, rows.map((r) => r.name.toLowerCase()), teamId],
  );
  const worn = await db.query<{ number: string; key: string }>(
    `SELECT r.number, lower(p.name) AS key FROM roster r JOIN players p ON p.id = r.player_id
      WHERE r.team_id = $1 AND r.user_id = $2 AND r.season_id IS NOT DISTINCT FROM $3 AND r.number = ANY($4::text[])`,
    [teamId, userId, seasonId, rows.map((r) => r.number)],
  );
  const named = await db.query<{ team: string; season: string | null }>(
    `SELECT t.name AS team, s.name AS season FROM teams t LEFT JOIN seasons s ON s.id = $3 AND s.user_id = $1
      WHERE t.id = $2 AND t.user_id = $1`,
    [userId, teamId, seasonId],
  );
  const sharedKeys = new Set(shared.rows.map((r) => r.key));
  const clashing = rows.filter((r) => sharedKeys.has(r.name.toLowerCase()));
  const suggestions = await distinctNames(
    db,
    userId,
    clashing.map((r) => ({ name: r.name, number: r.number, ...named.rows[0] })),
  );
  const out: RosterClash[] = clashing.map((r, i) => ({
    line: r.line!,
    code: "name_taken",
    suggestion: suggestions[i],
  }));
  for (const r of rows)
    if (worn.rows.some((w) => w.number === r.number && w.key !== r.name.toLowerCase()))
      out.push({ line: r.line!, code: "number_taken" });
  return out;
}

/** Tags a team or player onto photos. A player brings their number and, unless the photo has a
 *  team (or one is applied with them), their team, both from the roster of the photo's season:
 *  `seasonId`, else the season of the photo's event; a place with no season fits any. */
export async function applyToPhotos(
  db: Db,
  userId: string,
  a: { captureIds: string[]; teamId?: string; playerId?: string; seasonId?: string },
): Promise<Applied[] | null> {
  const team = a.teamId
    ? (await db.query<{ name: string }>(`SELECT name FROM teams WHERE id = $1 AND user_id = $2`, [a.teamId, userId]))
        .rows[0]
    : undefined;
  const player = a.playerId
    ? (
        await db.query<{ name: string }>(`SELECT name FROM players WHERE id = $1 AND user_id = $2`, [
          a.playerId,
          userId,
        ])
      ).rows[0]
    : undefined;
  if ((a.teamId && !team) || (a.playerId && !player)) return null;

  const rows = await db.query<{ id: string; tags: string[]; number: string | null; rosterTeam: string | null }>(
    `SELECT c.id, c.tags, r.number, rt.name AS "rosterTeam"
       FROM library_captures c
       LEFT JOIN sports_events se ON se.trip_id = c.trip_id
       LEFT JOIN LATERAL (
         SELECT r.number, r.team_id FROM roster r
          WHERE r.player_id = $3 AND (COALESCE($4, se.season_id) IS NULL OR r.season_id IS NULL
                                       OR r.season_id = COALESCE($4, se.season_id))
          ORDER BY r.season_id IS NOT DISTINCT FROM COALESCE($4, se.season_id) DESC,
                   EXISTS (SELECT 1 FROM event_teams et WHERE et.trip_id = c.trip_id AND et.team_id = r.team_id) DESC,
                   r.updated_at DESC
          LIMIT 1) r ON true
       LEFT JOIN teams rt ON rt.id = r.team_id
      WHERE c.id = ANY($1) AND c.user_id = $2`,
    [a.captureIds, userId, a.playerId ?? null, a.seasonId ?? null],
  );
  const applied: Applied[] = [];
  const groups = new Map<string, string[]>();
  for (const r of rows.rows) {
    const wanted = [
      ...(team ? [facetTag("Team", team.name)] : []),
      ...(player ? [facetTag("Player", player.name)] : []),
      ...(r.number ? [facetTag("Number", r.number)] : []),
      ...(!team && r.rosterTeam && !r.tags.some((t) => t.startsWith("Team|")) ? [facetTag("Team", r.rosterTeam)] : []),
    ];
    const tags = wanted.filter((t) => !r.tags.includes(t));
    if (tags.length === 0) continue;
    applied.push({ captureId: r.id, tags });
    const key = tags.join("\n");
    groups.set(key, [...(groups.get(key) ?? []), r.id]);
  }
  for (const [key, ids] of groups) await addTagsTx(db, userId, ids, key.split("\n"));
  return applied;
}

/** Undo of an apply: takes off exactly the tags it added, where they're still there. */
export async function unapply(db: Db, userId: string, applied: Applied[]): Promise<string[]> {
  const res = await db.query<{ id: string }>(
    `WITH v AS (SELECT v."captureId" AS id, ARRAY(SELECT jsonb_array_elements_text(v.tags)) AS gone
                  FROM jsonb_to_recordset($1::jsonb) AS v("captureId" uuid, tags jsonb)),
          upd AS (UPDATE captures_all c SET tags = ARRAY(SELECT t FROM unnest(c.tags) t WHERE NOT t = ANY(v.gone))
                    FROM v WHERE c.id = v.id AND c.user_id = $2 AND c.tags && v.gone RETURNING c.id, v.gone),
          src AS (DELETE FROM capture_tag_sources s USING upd
                   WHERE s.capture_id = upd.id AND s.tag = ANY(upd.gone) AND s.source = $3)
     SELECT id FROM upd`,
    [JSON.stringify(applied), userId, USER_SOURCE],
  );
  return res.rows.map((r) => r.id);
}
