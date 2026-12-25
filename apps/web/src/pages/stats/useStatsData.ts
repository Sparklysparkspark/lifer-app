import { useViewMode } from "../../hooks/useViewMode";
import { useMemo, useState } from "react";
import { apiPath, type ApiResponse } from "../../api/client";
import { useApiResource, useApiRoute } from "../../lib/resource";
import type { MonthRange } from "./timeline";
import type {
  ArchiveHealthResponse,
  PhotoFilter,
  PhotographyDnaResponse,
  SpeciesPortfolioResponse,
  StatsResponse,
  YearComparisonResponse,
} from "./types";

const EMPTY_PORTFOLIO: SpeciesPortfolioResponse = { species: [] };

// Everything the Stats page loads. The main stats follow the photo filter; the collection
// sections always cover the whole library. Each request is cancelled when it's superseded, and
// a page opened again starts from the last answers while it refetches (useApiResource).
// The timeline always covers every date; a picked range narrows the main stats.
export function useStatsData(filter: PhotoFilter, includeRaw = true, range: MonthRange | null = null) {
  // Species stats read Wildlife whatever the view, so they show only in it.
  const wildlife = useViewMode().view === "wildlife";
  const keepers = { filter: wildlife ? filter : ("all" as const), ...(includeRaw ? {} : { includeRaw: "0" as const }) };
  const main = useApiResource<StatsResponse>(apiPath("/stats", {}, { ...keepers, ...range }));
  // A new filter keeps the last stats up until its own answer lands.
  const [lastStats, setLastStats] = useState<StatsResponse | null>(main.data);
  if (main.data && main.data !== lastStats) setLastStats(main.data);
  const stats = main.data ?? lastStats;
  const timelineRes = useApiResource<ApiResponse<"/stats/timeline">>(apiPath("/stats/timeline", {}, keepers));
  const [lastTimeline, setLastTimeline] = useState(timelineRes.data);
  if (timelineRes.data && timelineRes.data !== lastTimeline) setLastTimeline(timelineRes.data);
  // What the last load threw; the page words it (EmptyState, connectionMessage).
  const loadError: unknown = main.error;

  // Always over the whole library, not narrowed by the keeper filter.
  const portfolioRes = useApiResource<SpeciesPortfolioResponse>(wildlife ? "/stats/species-portfolio" : null);
  const portfolio = portfolioRes.data ?? (portfolioRes.error ? EMPTY_PORTFOLIO : null);
  const archiveHealth = useApiResource<ArchiveHealthResponse>(wildlife ? "/stats/archive-health" : null);
  const photographyDna = useApiResource<PhotographyDnaResponse>(wildlife ? "/stats/photography-dna" : null);

  // null until the user picks a year; until then the comparison uses the two most recent.
  const [pickedYearA, setYearA] = useState<number | null>(null);
  const [pickedYearB, setYearB] = useState<number | null>(null);
  // Years to compare are every year on the timeline, newest first; defaults to the two most recent.
  const timeline = timelineRes.data ?? lastTimeline;
  const availableYears = useMemo(
    () => [...new Set(timeline?.months.map((m) => Number(m.month.slice(0, 4))))].sort((a, b) => b - a),
    [timeline],
  );
  const yearA = pickedYearA ?? availableYears[0] ?? null;
  const yearB = pickedYearB ?? availableYears[1] ?? null;
  const yearComparison = useApiRoute(
    wildlife && yearA !== null && yearB !== null ? apiPath("/stats/year-comparison", {}, { yearA, yearB }) : null,
  );

  return {
    stats,
    loadError,
    retry: () => void main.reload(),
    sectionError: !!(archiveHealth.error || photographyDna.error || yearComparison.error || timelineRes.error),
    timeline,
    portfolio,
    archiveHealth: archiveHealth.data,
    photographyDna: photographyDna.data,
    years: {
      available: availableYears,
      a: yearA,
      b: yearB,
      setA: setYearA,
      setB: setYearB,
      comparison: yearComparison.data as YearComparisonResponse | null,
    },
  };
}

export type StatsData = ReturnType<typeof useStatsData>;
