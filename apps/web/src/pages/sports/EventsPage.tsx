import { useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "../../components/Button";
import CoverImage from "../../components/CoverImage";
import EmptyState from "../../components/EmptyState";
import JobProgress from "../../components/JobProgress";
import { LoadingScreen } from "../../components/LoadingScreen";
import MediaCard from "../../components/MediaCard";
import Menu, { MenuItem, MenuPanel } from "../../components/Menu";
import PageHeader from "../../components/PageHeader";
import { useDropdownMenu } from "../../hooks/useDropdownMenu";
import { useJobPoll } from "../../hooks/useJobPoll";
import { useToast } from "../../hooks/useToast";
import { api, apiPath, type ApiResponse } from "../../api/client";
import { errorMessage } from "../../lib/errorMessage";
import { formatDate, formatNumber } from "../../lib/format";
import { backStateFor } from "../../lib/backLabel";
import { useReadyMarker } from "../../lib/readyMarker";
import ScheduleImportDialog from "./ScheduleImportDialog";
import { eventMatchup, useEventActions, useEventList, type Season, type SportsEvent } from "./useSportsEvents";

type ScheduleStatus = ApiResponse<"/sports/schedule/status">;

const CARD_MIN_PX = 240;

function EventCard({
  event,
  menu,
  onDelete,
  linkState,
}: {
  event: SportsEvent;
  menu: ReturnType<typeof useDropdownMenu<string>>;
  onDelete: () => void;
  linkState?: unknown;
}) {
  const { t } = useTranslation();
  const open = menu.openKey === event.tripId;
  const matchup = eventMatchup(event);
  const when = [formatDate(event.date, "medium"), event.venue].filter(Boolean).join(" · ");
  return (
    <MediaCard
      media={
        <CoverImage
          layout="single"
          coverPhotoUrl={event.coverPhotoId ? `/api/photos/${event.coverPhotoId}/thumb` : null}
          cropX={null}
          cropY={null}
          cropSize={null}
          quadSlots={[]}
          alt={event.name}
        />
      }
      title={<span title={event.name}>{event.name}</span>}
      titleClassName="line-clamp-2 break-words"
      titleLines={2}
      lines={[
        when && (
          <p key="when" className="truncate text-footnote text-muted" title={when}>
            {when}
          </p>
        ),
        matchup && (
          <p key="who" className="truncate text-footnote text-muted" title={matchup}>
            {matchup}
          </p>
        ),
      ]}
      footer={
        <p className="truncate text-footnote text-muted">{t("sportsEvents.photoCount", { count: event.photoCount })}</p>
      }
      actions={
        <Menu
          open={open}
          onToggle={() => menu.setOpenKey(open ? null : event.tripId)}
          menuRef={menu.ref}
          className="relative"
        >
          <MenuPanel className="w-36">
            <MenuItem danger onSelect={onDelete}>
              {t("common.delete")}
            </MenuItem>
          </MenuPanel>
        </Menu>
      }
      renderBody={(props) => <Link to={`/sports/events/${event.tripId}`} state={linkState} {...props} />}
    />
  );
}

// Events with no season sort last, under a heading of their own.
function sections(events: SportsEvent[], seasons: Season[]) {
  const byId = new Map(seasons.map((s) => [s.id, s]));
  const groups = new Map<string | null, SportsEvent[]>();
  for (const e of events) {
    const key = e.seasonId && byId.has(e.seasonId) ? e.seasonId : null;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  return [...groups.entries()]
    .map(([id, items]) => ({ id, season: id ? byId.get(id)! : null, items }))
    .sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : 0));
}

/** The Sports home: every event, a section per season, newest first. */
export default function EventsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const menu = useDropdownMenu<string>();
  const { events, total, seasons, error, loadingMore, loadMore, reload } = useEventList();
  const actions = useEventActions(reload);
  useReadyMarker(events !== null);
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  // A schedule saves in the background; its progress shows here and its end toasts with Undo.
  const schedule = useJobPoll<ScheduleStatus>("/sports/schedule/status", {
    onFinish: (status) => {
      void reload();
      const result = status.result;
      if (status.error) toast.error(errorMessage(status.error, t("sportsEvents.schedule.failed")));
      else if (result)
        toast.show(t("sportsEvents.schedule.done", { count: result.created, n: formatNumber(result.created) }), {
          actions: [
            {
              label: t("common.undo"),
              onClick: () =>
                void api
                  .post(apiPath("/sports/schedule/undo", {}), { tripIds: result.tripIds, seasonIds: result.seasonIds })
                  .then(reload)
                  .catch((err: unknown) => toast.error(errorMessage(err, t("sportsEvents.undoFailed")))),
            },
          ],
        });
    },
  });
  const addSchedule = (
    <Button variant="secondary" onClick={() => setAdding(true)} disabled={!!schedule.status?.running}>
      {t("sportsEvents.schedule.button")}
    </Button>
  );
  const groups = useMemo(() => (events ? sections(events, seasons) : []), [events, seasons]);

  if (!events) {
    return error ? (
      <EmptyState
        title={t("sportsEvents.loadFailed")}
        error={error}
        action={{ label: t("common.retry"), onClick: () => void reload() }}
      />
    ) : (
      <LoadingScreen />
    );
  }

  return (
    <div data-mode="sports">
      <PageHeader topLevel title={t("nav.events")} actions={addSchedule} />
      <main className="space-y-section p-page">
        {schedule.status?.running && (
          <JobProgress status={schedule.status} fallbackLabel={t("sportsEvents.schedule.progress")} />
        )}
        {events.length === 0 ? (
          <EmptyState
            title={t("sportsEvents.empty.title")}
            description={t("sportsEvents.empty.description")}
            action={{ label: t("nav.importPhotos"), onClick: () => navigate("/import") }}
          />
        ) : (
          groups.map(({ id, season, items }) => (
            <section key={id ?? "none"} aria-labelledby={`season-${id ?? "none"}`} className="space-y-3">
              <h2 id={`season-${id ?? "none"}`} className="min-w-0 break-words text-headline font-semibold">
                {season ? season.name : t("sportsEvents.noSeason")}
              </h2>
              <div
                className="grid gap-item"
                style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${CARD_MIN_PX}px, 1fr))` }}
              >
                {items.map((e) => (
                  // Offscreen cards skip layout, so a thousand events open as fast as twenty. The
                  // padding (cancelled by the margin) keeps the hover shadow and focus ring unclipped.
                  <div
                    key={e.tripId}
                    className="-m-2 p-2"
                    style={{ contentVisibility: "auto", containIntrinsicSize: `auto ${CARD_MIN_PX + 100}px` }}
                  >
                    <EventCard
                      event={e}
                      menu={menu}
                      onDelete={() => void actions.remove(e)}
                      linkState={backStateFor(location, t, t("nav.events"))}
                    />
                  </div>
                ))}
              </div>
            </section>
          ))
        )}
        {events.length < total && (
          <div className="flex flex-col items-center gap-2 py-4">
            <p className="text-footnote text-muted">
              {t("sportsEvents.shown", { shown: formatNumber(events.length), total: formatNumber(total) })}
            </p>
            <Button variant="secondary" loading={loadingMore} onClick={() => void loadMore()}>
              {t("sportsEvents.showMore")}
            </Button>
          </div>
        )}
      </main>
      {adding && (
        <ScheduleImportDialog
          defaultSport={events[0]?.sport ?? ""}
          onClose={() => setAdding(false)}
          onSave={(body) => schedule.start("/sports/schedule/import", body)}
        />
      )}
    </div>
  );
}
