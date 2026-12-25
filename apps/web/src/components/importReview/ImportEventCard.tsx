import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SPORTS } from "@lifer/shared";
import Button from "../Button";
import Panel from "../Panel";
import Select from "../Select";
import { NameField } from "../TextField";
import { formatDateSpan, formatList, formatNumber } from "../../lib/format";
import type { EventDraft } from "./importEvents";
import type { useImportEvents } from "./useImportEvents";

const SHOWN = 3;
// Whole hours, as on a trip's checklists: time zones and daylight saving are what put a clock out.
const OFFSET_HOURS = Array.from({ length: 25 }, (_, i) => i - 12);

// New events the batch's photos split into, each offered, never made without Accept.
export default function ImportEventCard({
  events,
  selected,
}: {
  events: ReturnType<typeof useImportEvents>;
  /** The photos ticked on the page; Split cuts at the earliest of an event's own. */
  selected: ReadonlySet<string>;
}) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const [allFits, setAllFits] = useState(false);
  const { drafts, accepted, fits } = events;
  if (drafts.length === 0 && accepted.length === 0 && fits.length === 0 && !events.timesLookOff) return null;
  const shown = all ? drafts : drafts.slice(0, SHOWN);
  const shownFits = allFits ? fits : fits.slice(0, SHOWN);
  return (
    <section aria-label={t("import.events.label")} className="mb-4 flex flex-col gap-2" data-event-card>
      {accepted.map((a) => (
        <p key={a.tripId} className="flex flex-wrap items-center gap-x-2 text-callout text-muted" data-event-added>
          <span className="min-w-0 break-words">
            {t("import.events.added", { count: a.keys.length, formatted: formatNumber(a.keys.length), name: a.name })}
          </span>
          <Button variant="link" size="sm" onClick={() => void events.remove(a)}>
            {t("import.events.remove")}
          </Button>
        </p>
      ))}
      {shownFits.map((m) => (
        <Panel key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-2" data-event-fit>
          <div className="min-w-0 flex-1 basis-56">
            <p className="break-words text-callout font-semibold text-ink">{m.name}</p>
            <p className="text-footnote text-muted">
              {t("import.events.fits", { count: m.photoKeys.length, formatted: formatNumber(m.photoKeys.length) })}
            </p>
          </div>
          <Button
            variant="primary"
            size="sm"
            aria-label={t("import.events.addToNamed", { name: m.name })}
            onClick={() => events.join(m)}
          >
            {t("import.events.addTo")}
          </Button>
        </Panel>
      ))}
      {fits.length > SHOWN && (
        <div>
          <Button variant="link" size="sm" onClick={() => setAllFits(!allFits)}>
            {allFits
              ? t("import.events.fewer")
              : t("import.events.more", {
                  count: fits.length - SHOWN,
                  formatted: formatNumber(fits.length - SHOWN),
                })}
          </Button>
        </div>
      )}
      {shown.map((d) => (
        <Draft key={d.key} d={d} next={drafts[drafts.indexOf(d) + 1]} events={events} selected={selected} />
      ))}
      {drafts.length > SHOWN && (
        <div>
          <Button variant="link" size="sm" onClick={() => setAll(!all)}>
            {all
              ? t("import.events.fewer")
              : t("import.events.more", {
                  count: drafts.length - SHOWN,
                  formatted: formatNumber(drafts.length - SHOWN),
                })}
          </Button>
        </div>
      )}
      {events.timesLookOff && (
        <Select
          label={t("trips.checklists.clock")}
          value={events.offsetHours}
          onChange={(e) => events.setOffsetHours(Number(e.target.value))}
        >
          {OFFSET_HOURS.map((h) => (
            <option key={h} value={h}>
              {h === 0
                ? t("trips.checklists.clockLocal")
                : h > 0
                  ? t("trips.checklists.clockBehind", { hours: h })
                  : t("trips.checklists.clockAhead", { hours: -h })}
            </option>
          ))}
        </Select>
      )}
    </section>
  );
}

function Draft({
  d,
  next,
  events,
  selected,
}: {
  d: EventDraft;
  next: EventDraft | undefined;
  events: ReturnType<typeof useImportEvents>;
  selected: ReadonlySet<string>;
}) {
  const { t } = useTranslation();
  const edit = events.edits[d.key] ?? {};
  const sport = edit.sport ?? d.sport ?? "";
  const dates = formatDateSpan(d.from, d.to, "medium", true);
  const count = { count: d.keys.length, formatted: formatNumber(d.keys.length) };
  // Split at the earliest ticked photo that isn't already the event's first.
  const cutAt = d.keys.slice(1).find((k) => selected.has(k));
  const teams = formatList(d.teams.map((x) => x.name));
  return (
    <Panel className="flex flex-col gap-3" data-event-draft>
      <div className="min-w-0">
        <p className="break-words text-callout font-semibold text-ink">
          {d.venue
            ? t("import.events.titleAt", { dates, venue: d.venue, ...count })
            : t("import.events.title", { dates, ...count })}
        </p>
        {teams && <p className="break-words text-footnote text-muted">{teams}</p>}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
          <span className="text-footnote font-medium">{t("import.events.name")}</span>
          <NameField
            value={edit.name ?? ""}
            placeholder={t("import.events.namePlaceholder")}
            onChange={(e) => events.edit(d.key, { name: e.target.value })}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-footnote font-medium">{t("import.events.sport")}</span>
          <Select variant="form" value={sport} onChange={(e) => events.edit(d.key, { sport: e.target.value })}>
            {!sport && <option value="">{t("import.events.chooseSport")}</option>}
            {SPORTS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          variant="primary"
          size="sm"
          disabled={!sport}
          loading={events.busy.has(d.key)}
          onClick={() => void events.accept(d)}
        >
          {t("import.events.accept")}
        </Button>
        <Button variant="secondary" size="sm" disabled={!next} onClick={() => next && events.merge(next)}>
          {t("import.events.mergeNext")}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={!cutAt}
          tooltip={cutAt ? undefined : { label: t("import.events.splitAt"), description: t("import.events.splitHint") }}
          onClick={() => cutAt && events.split(cutAt)}
        >
          {t("import.events.splitAt")}
        </Button>
        <Button variant="link" size="sm" onClick={() => events.dismiss(d.key)}>
          {t("import.events.notNow")}
        </Button>
      </div>
    </Panel>
  );
}
