import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import Button from "../../components/Button";
import { formatMonthName } from "../../lib/format";

export interface TimelineMonth {
  /** YYYY-MM, or null for photos with no date. */
  month: string | null;
  count: number;
}

// The edge strip that jumps the newest-first grid to a year or month: years down the right edge, the
// open year's months beneath it. Years scroll within the strip, so decades of photos still fit.
export default function TimelineScrubber({
  months,
  current,
  onJump,
  onUndated,
}: {
  /** From GET /gallery/months: newest first, undated last. */
  months: readonly TimelineMonth[];
  /** The month the listing starts at, or null for the newest. */
  current: string | null;
  onJump: (month: string) => void;
  onUndated: () => void;
}) {
  const { t } = useTranslation();
  const { years, undated } = useMemo(() => {
    const byYear = new Map<string, TimelineMonth[]>();
    let undated = 0;
    for (const m of months) {
      if (m.month === null) undated += m.count;
      else byYear.set(m.month.slice(0, 4), [...(byYear.get(m.month.slice(0, 4)) ?? []), m]);
    }
    return { years: [...byYear.entries()], undated };
  }, [months]);
  if (years.length === 0 && undated === 0) return null;
  const openYear = current?.slice(0, 4) ?? years[0]?.[0];
  return (
    <nav
      aria-label={t("library.timeline.label")}
      // design-token: below the app title bar (52px) and the sticky header, clear of the scroll bar.
      className="fixed top-[120px] right-1 bottom-4 z-10 flex w-14 flex-col items-center gap-0.5 overflow-y-auto rounded-control bg-surface/90 py-1 text-footnote"
    >
      {years.map(([year, list]) => (
        <div key={year} className="flex w-full flex-col items-center">
          <Button
            variant={year === openYear ? "secondary" : "link"}
            size="sm"
            aria-current={year === openYear ? "true" : undefined}
            onClick={() => onJump(list[0].month!)}
            tooltip={{ label: t("library.timeline.year", { year, count: list.reduce((n, m) => n + m.count, 0) }) }}
          >
            {year}
          </Button>
          {year === openYear &&
            list.map((m) => (
              <Button
                key={m.month}
                variant="link"
                size="sm"
                aria-current={m.month === current ? "true" : undefined}
                onClick={() => onJump(m.month!)}
                tooltip={{ label: t("library.timeline.month", { count: m.count }) }}
                className={m.month === current ? "font-semibold" : "text-muted"}
              >
                {formatMonthName(Number(m.month!.slice(5)) - 1, "short")}
              </Button>
            ))}
        </div>
      ))}
      {undated > 0 && (
        <Button variant="link" size="sm" onClick={onUndated} className="text-muted">
          {t("library.timeline.undated")}
        </Button>
      )}
    </nav>
  );
}
