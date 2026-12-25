// Stats' Sports section: photos per event, per season and per player, over the same keepers and
// dates as the rest of the page. Players are their Player| tags, which stay the truth.
import { Type, type Static } from "typebox";
import type { PoolClient } from "pg";
import { capturesFor } from "../lib/modes.js";

const Count = Type.Integer({ description: "Photos" });
export const SportsStats = Type.Object({
  events: Type.Array(Type.Object({ id: Type.String(), name: Type.String(), count: Count })),
  seasons: Type.Array(Type.Object({ id: Type.String(), name: Type.String(), sport: Type.String(), count: Count })),
  players: Type.Array(Type.Object({ name: Type.String(), count: Count })),
});
export type SportsStats = Static<typeof SportsStats>;

/** Every event, season and player with photos in `scope` (a WHERE fragment over `c`), most first. */
export async function loadSportsStats(
  db: Pick<PoolClient, "query">,
  userId: string,
  scope: string,
): Promise<SportsStats> {
  const res = await db.query<{
    kind: "event" | "season" | "player";
    id: string;
    name: string;
    sport: string;
    count: number;
  }>(
    `WITH c AS (SELECT c.trip_id, c.tags FROM ${capturesFor(["sports"])} c WHERE c.user_id = $1 AND ${scope}),
          ev AS (SELECT trip_id, count(*)::int AS n FROM c WHERE trip_id IS NOT NULL GROUP BY trip_id),
          se AS (SELECT se.trip_id, se.season_id, t.name, ev.n FROM ev
                   JOIN sports_events se ON se.trip_id = ev.trip_id JOIN trips t ON t.id = ev.trip_id)
     SELECT 'event' AS kind, trip_id::text AS id, name, '' AS sport, n AS count FROM se
     UNION ALL
     SELECT 'season', s.id::text, s.name, s.sport, sum(se.n)::int FROM se JOIN seasons s ON s.id = se.season_id
      GROUP BY s.id
     UNION ALL
     SELECT 'player', '', substr(tag, 8), '', count(*)::int FROM c, unnest(c.tags) tag
      WHERE tag LIKE 'Player|%' GROUP BY tag
     ORDER BY 1, 5 DESC, 3`,
    [userId],
  );
  const out: SportsStats = { events: [], seasons: [], players: [] };
  for (const r of res.rows) {
    if (r.kind === "event") out.events.push({ id: r.id, name: r.name, count: r.count });
    else if (r.kind === "season") out.seasons.push({ id: r.id, name: r.name, sport: r.sport, count: r.count });
    else out.players.push({ name: r.name, count: r.count });
  }
  return out;
}
