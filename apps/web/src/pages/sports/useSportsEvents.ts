import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, apiPath, type ApiBody, type ApiResponse } from "../../api/client";
import { useToast } from "../../hooks/useToast";
import { useApiResource } from "../../lib/resource";
import { errorMessage } from "../../lib/errorMessage";

export type SportsEvent = ApiResponse<"/sports/events/{id}">;
export type Season = ApiResponse<"/sports/seasons">["items"][number];
type CreateBody = ApiBody<"/sports/events", "post">;

const PAGE = 100;

async function fetchList(_key: string, signal: AbortSignal) {
  const [page, seasons] = await Promise.all([
    api.get(apiPath("/sports/events", {}, { limit: PAGE, offset: 0 }), { signal }),
    api.get(apiPath("/sports/seasons", {}), { signal }),
  ]);
  return { events: page.items, total: page.total, seasons: seasons.items };
}

/** Events newest first, a page at a time (a library can hold thousands), and the seasons that
 *  head their sections. A reload keeps what is shown until the answer arrives. */
export function useEventList() {
  const first = useApiResource("sports-events", fetchList);
  const [more, setMore] = useState<SportsEvent[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  const { reload: reloadFirst } = first;

  const firstEvents = first.data?.events;
  const events = useMemo(
    () =>
      firstEvents ? [...firstEvents, ...more.filter((m) => !firstEvents.some((e) => e.tripId === m.tripId))] : null,
    [firstEvents, more],
  );

  const reload = useCallback(async () => {
    setMore([]);
    await reloadFirst();
  }, [reloadFirst]);

  const loadMore = useCallback(async () => {
    if (!events) return;
    setLoadingMore(true);
    try {
      const page = await api.get(apiPath("/sports/events", {}, { limit: PAGE, offset: events.length }));
      setMore((prev) => [...prev, ...page.items]);
      setMoreError(null);
    } catch (err) {
      setMoreError(err);
    } finally {
      setLoadingMore(false);
    }
  }, [events]);

  return {
    events,
    total: first.data?.total ?? 0,
    seasons: first.data?.seasons ?? [],
    error: first.error ?? moreError,
    loadingMore,
    loadMore,
    reload,
  };
}

async function fetchEvent(key: string, signal: AbortSignal) {
  const id = key.slice("sports-event:".length);
  const [event, photos, seasons] = await Promise.all([
    api.get(apiPath("/sports/events/{id}", { id }), { signal }),
    api.get(apiPath("/trips/{id}/photos", { id }), { signal }),
    api.get(apiPath("/sports/seasons", {}), { signal }),
  ]);
  return { event, photos: photos.items, seasons: seasons.items };
}

/** One event and its photos. */
export function useEvent(id: string | undefined) {
  const res = useApiResource(id ? `sports-event:${id}` : null, fetchEvent);
  const { reload: reloadRes } = res;
  const reload = useCallback(async () => reloadRes(), [reloadRes]);
  return {
    event: res.data?.event ?? null,
    photos: res.data?.photos ?? null,
    seasons: res.data?.seasons ?? [],
    error: res.error,
    reload,
  };
}

/** The body that makes `e` again, with its photos: the Undo of a delete. */
function recreate(e: SportsEvent, captureIds: string[]): CreateBody {
  return {
    name: e.name,
    date: e.date ?? (e.startsAt ?? new Date().toISOString()).slice(0, 10),
    sport: e.sport as CreateBody["sport"],
    seasonId: e.seasonId,
    startsAt: e.startsAt,
    endsAt: e.endsAt,
    venue: e.venue,
    lat: e.lat,
    lon: e.lon,
    score: e.score,
    teams: e.teams.map(({ teamId, side }) => ({ teamId, side })),
    ...(captureIds.length ? { captureIds } : {}),
  };
}

export type EventDetails = {
  name: string;
  date: string;
  venue: string | null;
  score: string | null;
  seasonId: string | null;
  teams: { teamId: string; side: "home" | "away" | null }[];
};

/** Runs a change, then toasts `done` with an Undo that puts it back; `after` reloads after each. */
export function useUndoable(after: () => void | Promise<void>) {
  const { t } = useTranslation();
  const toast = useToast();
  return useCallback(
    async (work: () => Promise<void>, undo: () => Promise<void>, done: string, failed: string) => {
      try {
        await work();
      } catch (err) {
        toast.error(errorMessage(err, failed));
        return false;
      }
      await after();
      toast.show(done, {
        actions: [
          {
            label: t("common.undo"),
            onClick: () =>
              void undo()
                .then(after)
                .catch((err: unknown) => toast.error(errorMessage(err, t("sportsEvents.undoFailed")))),
          },
        ],
      });
      return true;
    },
    [after, t, toast],
  );
}

/** Every change to an event, each answered with a toast whose Undo puts it back. */
export function useEventActions(after: () => void | Promise<void>) {
  const { t } = useTranslation();
  const toast = useToast();
  const run = useUndoable(after);

  const remove = useCallback(
    async (e: SportsEvent) => {
      let ids: string[] = [];
      try {
        ids = (await api.get(apiPath("/trips/{id}/photos", { id: e.tripId }))).items.map((p) => p.captureId);
      } catch (err) {
        toast.error(errorMessage(err, t("sportsEvents.deleteFailed")));
        return false;
      }
      return run(
        async () => void (await api.delete(apiPath("/sports/events/{id}", { id: e.tripId }))),
        async () => void (await api.post(apiPath("/sports/events", {}), recreate(e, ids))),
        t("sportsEvents.deleted", { name: e.name }),
        t("sportsEvents.deleteFailed"),
      );
    },
    [run, t, toast],
  );

  const merge = useCallback(
    async (into: SportsEvent, from: SportsEvent) => {
      let merged: ApiResponse<"/sports/events/{id}/merge", "post">["merged"] | null = null;
      return run(
        async () => {
          merged = (await api.post(apiPath("/sports/events/{id}/merge", { id: into.tripId }), { eventId: from.tripId }))
            .merged;
        },
        async () => {
          if (!merged) return;
          // The photos go back to the event that came back, so this one loses them.
          await api.post(apiPath("/sports/events", {}), merged as CreateBody);
        },
        t("sportsEvents.merged", { name: from.name }),
        t("sportsEvents.mergeFailed"),
      );
    },
    [run, t],
  );

  const split = useCallback(
    async (from: SportsEvent, captureIds: string[]) => {
      let made: string | null = null;
      return run(
        async () => {
          const body = { ...recreate(from, captureIds), name: undefined };
          made = (await api.post(apiPath("/sports/events", {}), body)).tripId;
        },
        async () => {
          if (made) await api.post(apiPath("/sports/events/{id}/merge", { id: from.tripId }), { eventId: made });
        },
        t("sportsEvents.split", { count: captureIds.length }),
        t("sportsEvents.splitFailed"),
      );
    },
    [run, t],
  );

  const save = useCallback(
    async (e: SportsEvent, next: EventDetails) => {
      const write = async (d: EventDetails) => {
        await api.patch(apiPath("/trips/{id}", { id: e.tripId }), { name: d.name, startDate: d.date, endDate: d.date });
        await api.patch(apiPath("/sports/events/{id}", { id: e.tripId }), {
          venue: d.venue,
          score: d.score,
          seasonId: d.seasonId,
          teams: d.teams,
        });
      };
      const old: EventDetails = {
        name: e.name,
        date: e.date ?? next.date,
        venue: e.venue,
        score: e.score,
        seasonId: e.seasonId,
        teams: e.teams.map(({ teamId, side }) => ({ teamId, side })),
      };
      return run(
        () => write(next),
        () => write(old),
        t("sportsEvents.saved"),
        t("sportsEvents.saveFailed"),
      );
    },
    [run, t],
  );

  return { remove, merge, split, save };
}

/** Events a day either side of `e`, for Merge to offer. */
export async function eventsNear(e: SportsEvent): Promise<SportsEvent[]> {
  const day = e.date ? new Date(`${e.date}T00:00:00Z`) : new Date();
  const shift = (n: number) => new Date(day.getTime() + n * 86_400_000).toISOString().slice(0, 10);
  const res = await api.get(
    apiPath("/sports/events", {}, { from: shift(-1), to: shift(1), sport: e.sport as CreateBody["sport"], limit: 50 }),
  );
  return res.items.filter((x) => x.tripId !== e.tripId);
}

/** "Riverside Lions v Tigers  3-1": who played and how it ended. */
export function eventMatchup(e: SportsEvent): string {
  const names = e.teams.map((x) => x.name);
  const who = names.length === 2 ? `${names[0]} v ${names[1]}` : names.join(", ");
  return [who, e.score].filter(Boolean).join("  ");
}
