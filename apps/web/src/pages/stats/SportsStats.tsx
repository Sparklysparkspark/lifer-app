import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { apiPath, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import EmptyState from "../../components/EmptyState";
import SearchInput from "../../components/SearchInput";
import { useApiResource } from "../../lib/resource";
import { formatNumber } from "../../lib/format";
import { normalizeForSearch } from "../../lib/searchNormalize";
import { sportName } from "../gallery/galleryHelpers";
import { ChartCard } from "./StatsUi";
import type { MonthRange } from "./timeline";

// Rows a list shows before Show all.
const TOP = 20;

type Row = { key: string; label: string; count: number; to: string };

/** Photos per event, player and season, over the page's keepers and dates (Sports view only). */
export default function SportsStats({ includeRaw, range }: { includeRaw: boolean; range: MonthRange | null }) {
  const { t } = useTranslation();
  const { data } = useApiResource<ApiResponse<"/stats/sports">>(
    apiPath("/stats/sports", {}, { ...(includeRaw ? {} : { includeRaw: "0" as const }), ...range }),
  );
  if (!data) return null;
  const multiSport = new Set(data.seasons.map((s) => s.sport)).size > 1;
  return (
    // grid-cols-1 lets a column shrink below its longest name, so names truncate on a phone.
    <div className="grid grid-cols-1 gap-section lg:grid-cols-3">
      <RankedList
        title={t("stats.sports.events")}
        find={t("photoFilters.sports.findEvent")}
        empty={t("stats.sports.noEvents")}
        rows={data.events.map((e) => ({ key: e.id, label: e.name, count: e.count, to: `/gallery?event=${e.id}` }))}
      />
      <RankedList
        title={t("stats.sports.players")}
        find={t("photoFilters.sports.findPlayer")}
        empty={t("stats.sports.noPlayers")}
        rows={data.players.map((p) => ({
          key: p.name,
          label: p.name,
          count: p.count,
          to: `/gallery?${new URLSearchParams({ facet: `Player|${p.name}` })}`,
        }))}
      />
      <RankedList
        title={t("stats.sports.seasons")}
        find={t("photoFilters.sports.findSeason")}
        empty={t("stats.sports.noSeasons")}
        rows={data.seasons.map((s) => ({
          key: s.id,
          label: multiSport ? `${s.name} ${sportName(s.sport)}` : s.name,
          count: s.count,
          to: `/gallery?season=${s.id}`,
        }))}
      />
    </div>
  );
}

// The top rows, most photos first; Show all opens the rest in a scrolling list with a search.
function RankedList({ title, find, empty, rows }: { title: string; find: string; empty: string; rows: Row[] }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState("");
  const q = normalizeForSearch(query);
  const shown = !all ? rows.slice(0, TOP) : q ? rows.filter((r) => normalizeForSearch(r.label).includes(q)) : rows;
  return (
    <ChartCard title={title}>
      {rows.length === 0 ? (
        <EmptyState compact title={empty} />
      ) : (
        <>
          {all && rows.length > 8 && (
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder={find}
              aria-label={find}
              className="mb-2 w-full"
            />
          )}
          <ol className={`space-y-1 text-callout ${all ? "max-h-96 overflow-y-auto" : ""}`}>
            {shown.map((r) => (
              <li key={r.key}>
                <Link
                  to={r.to}
                  aria-label={`${r.label}, ${t("stats.charts.countryPhotos", { count: r.count })}`}
                  className="flex items-baseline gap-2 rounded-control text-ink hover:text-link"
                >
                  <span className="min-w-0 flex-1 truncate" title={r.label}>
                    {r.label}
                  </span>
                  <span className="shrink-0 tabular-nums text-footnote text-muted">{formatNumber(r.count)}</span>
                </Link>
              </li>
            ))}
          </ol>
          {rows.length > TOP && (
            <Button variant="link" size="sm" className="mt-2" onClick={() => setAll(!all)}>
              {all ? t("stats.sports.showTop", { count: TOP }) : t("stats.sports.showAll", { count: rows.length })}
            </Button>
          )}
        </>
      )}
    </ChartCard>
  );
}
