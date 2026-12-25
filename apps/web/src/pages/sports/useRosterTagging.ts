import { useEffect, useMemo, useState } from "react";
import { api, apiPath } from "../../api/client";
import type { TagSuggestion } from "../../components/TagEditor";
import { facetTag } from "@lifer/shared";
import { expandTyped, rosterSuggestions, typedNumber, type RosterEntry } from "./rosterCodes";

// Before the roster arrives (or offline) a typed code still means a number.
const numberOnly = (x: string) => {
  const n = typedNumber(x);
  return n ? [facetTag("Number", n)] : null;
};

/** The tag field's roster hooks, loaded once `enabled`: every team's players, those on
 *  `firstTeamIds` in `seasonId` (or in no season) first, then players on no roster. */
export function useRosterTagging(
  enabled: boolean,
  firstTeamIds: readonly string[] = [],
  seasonId: string | null = null,
): { suggest?: (draft: string) => TagSuggestion[]; expand?: (typed: string) => string[] | null } {
  const [entries, setEntries] = useState<RosterEntry[] | null>(null);
  const firstKey = firstTeamIds.join(",");

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const first = new Set(firstKey ? firstKey.split(",") : []);
    void (async () => {
      const [{ teams }, { players }] = await Promise.all([
        api.get(apiPath("/sports/teams", {}), { signal }),
        api.get(apiPath("/sports/players", {}), { signal }),
      ]);
      // shortcut: one roster request per team; hundreds of teams would want a single call.
      const lines = (
        await Promise.all(
          teams.map((team) =>
            api
              .get(apiPath("/sports/teams/{id}/roster", { id: team.id }), { signal })
              .then((r) => r.roster.map((l) => ({ ...l, team: team.name }))),
          ),
        )
      ).flat();
      const all: RosterEntry[] = lines.map((l) => ({
        name: l.name,
        number: l.number,
        team: l.team,
        first: first.has(l.teamId) && (!seasonId || l.seasonId === seasonId || l.seasonId === null),
      }));
      const rostered = new Set(all.map((e) => e.name.toLowerCase()));
      for (const p of players)
        if (!rostered.has(p.name.toLowerCase())) all.push({ name: p.name, number: null, team: null, first: false });
      // One entry per player, number and team, the first-team copy kept.
      const seen = new Set<string>();
      setEntries(
        all
          .sort((a, b) => Number(b.first) - Number(a.first))
          .filter((e) => {
            const key = `${e.name}\n${e.number}\n${e.team}`;
            return !seen.has(key) && !!seen.add(key);
          }),
      );
    })().catch(() => {});
    return () => controller.abort();
  }, [enabled, firstKey, seasonId]);

  return useMemo(
    () =>
      entries
        ? { suggest: (d: string) => rosterSuggestions(entries, d), expand: (x: string) => expandTyped(entries, x) }
        : enabled
          ? { expand: numberOnly }
          : {},
    [entries, enabled],
  );
}
