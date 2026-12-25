import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, apiPath, type ApiBody } from "../../api/client";
import { useToast } from "../../hooks/useToast";
import { errorMessage } from "../../lib/errorMessage";
import { formatDateSpan } from "../../lib/format";
import { ignore } from "../../lib/ignore";
import { draftEvents, smallHours, type EventDraft, type FoundEvent } from "./importEvents";

type CreateBody = ApiBody<"/sports/events", "post">;
export interface ImportPhoto {
  key: string;
  takenAt: string;
  gps?: { lat: number; lon: number } | null;
}
export interface Accepted {
  tripId: string;
  name: string;
  keys: string[];
  /** An event that was already there: Remove only takes the photos back out. */
  existing?: boolean;
}
export interface EventMatch {
  id: string;
  name: string;
  photoKeys: string[];
}
export interface DraftEdit {
  name?: string;
  sport?: string;
}

/** Sports Import: the photos with no event are grouped into new events (POST /trips/import-suggestions),
 *  and the page offers each. Nothing joins an event until Accept; each step has an Undo. */
export function useImportEvents({
  photos,
  enabled,
  stage,
}: {
  /** Photos going into no event or trip yet. */
  photos: ImportPhoto[];
  enabled: boolean;
  stage: (keys: string[], change: { tripId: string | null }) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [found, setFound] = useState<FoundEvent[]>([]);
  const [matches, setMatches] = useState<EventMatch[]>([]);
  const [answered, setAnswered] = useState("");
  const [offsetHours, setOffsetHours] = useState(0);
  const [cuts, setCuts] = useState<ReadonlySet<string>>(new Set());
  const [joins, setJoins] = useState<ReadonlySet<string>>(new Set());
  const [edits, setEdits] = useState<Record<string, DraftEdit>>({});
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [accepted, setAccepted] = useState<Accepted[]>([]);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

  const queryKey = enabled ? photos.map((p) => `${p.key}|${p.takenAt}|${p.gps?.lat}|${p.gps?.lon}`).join("\n") : "";
  useEffect(() => {
    if (!queryKey) return;
    // Waits for a pick's checks to settle, so a big card asks a few times, not hundreds.
    const timer = setTimeout(() => {
      api
        .post("/trips/import-suggestions", {
          groups: [],
          mode: "sports",
          ...(offsetHours ? { clockOffsetMinutes: offsetHours * 60 } : {}),
          photos: photos.map((p) => ({
            key: p.key,
            takenAt: p.takenAt,
            ...(p.gps ? { lat: p.gps.lat, lon: p.gps.lon } : {}),
          })),
        })
        .then((res) => {
          setFound(res.newEvents ?? []);
          setMatches(res.events ?? []);
          setAnswered(`${queryKey}|${offsetHours}`);
        })
        .catch(ignore("Couldn't group the photos into events"));
    }, 600);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the serialised photos are the dependency
  }, [queryKey, offsetHours]);

  const drafts = useMemo(
    () => draftEvents(photos, found, cuts, joins, offsetHours * 60).filter((d) => !dismissed.has(d.key)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `found` follows the photos
    [found, cuts, joins, dismissed, offsetHours],
  );

  const withUndo = (message: string, undo: () => void) =>
    toast.show(message, { actions: [{ label: t("common.undo"), onClick: undo }] });

  const merge = useCallback(
    (next: EventDraft) => {
      const was = { cuts, joins };
      setCuts(new Set([...cuts].filter((k) => k !== next.key)));
      setJoins(new Set(joins).add(next.key));
      withUndo(t("import.events.merged"), () => (setCuts(was.cuts), setJoins(was.joins)));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- withUndo only reads t and toast
    [cuts, joins, t, toast],
  );

  const split = useCallback(
    (at: string) => {
      const was = { cuts, joins };
      setJoins(new Set([...joins].filter((k) => k !== at)));
      setCuts(new Set(cuts).add(at));
      withUndo(t("import.events.split"), () => (setCuts(was.cuts), setJoins(was.joins)));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- withUndo only reads t and toast
    [cuts, joins, t, toast],
  );

  const dismiss = useCallback(
    (key: string) => {
      setDismissed((prev) => new Set(prev).add(key));
      withUndo(t("import.events.dismissed"), () => setDismissed((prev) => new Set([...prev].filter((k) => k !== key))));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- withUndo only reads t and toast
    [t, toast],
  );

  const remove = useCallback(
    async (a: Accepted) => {
      stage(a.keys, { tripId: null });
      setAccepted((prev) => prev.filter((x) => x.tripId !== a.tripId));
      if (a.existing) return;
      await api.delete(apiPath("/sports/events/{id}", { id: a.tripId })).catch(ignore("Couldn't remove the new event"));
    },
    [stage],
  );

  const accept = useCallback(
    async (d: EventDraft) => {
      const edit = edits[d.key] ?? {};
      const sport = (edit.sport ?? d.sport) as CreateBody["sport"] | null;
      if (!sport) return;
      setBusy((prev) => new Set(prev).add(d.key));
      try {
        const name = edit.name?.trim();
        const made = await api.post(apiPath("/sports/events", {}), {
          ...(name ? { name } : {}),
          date: d.from.slice(0, 10),
          sport,
          startsAt: d.from,
          endsAt: d.to,
          venue: d.venue,
          lat: d.lat,
          lon: d.lon,
          teams: d.teams.map(({ teamId, side }) => ({ teamId, side })) as CreateBody["teams"],
        });
        const done = {
          tripId: made.tripId,
          name: name || d.venue || formatDateSpan(d.from, d.to, "medium", true),
          keys: d.keys,
        };
        stage(d.keys, { tripId: made.tripId });
        setAccepted((prev) => [...prev, done]);
        toast.show(t("import.events.accepted", { count: d.keys.length }), {
          actions: [{ label: t("common.undo"), onClick: () => void remove(done) }],
        });
      } catch (err) {
        toast.error(errorMessage(err, t("import.events.acceptFailed")));
      } finally {
        setBusy((prev) => new Set([...prev].filter((k) => k !== d.key)));
      }
    },
    [edits, remove, stage, t, toast],
  );

  const join = useCallback(
    (m: EventMatch) => {
      const done = { tripId: m.id, name: m.name, keys: m.photoKeys, existing: true };
      stage(m.photoKeys, { tripId: m.id });
      setAccepted((prev) => [...prev, done]);
      toast.show(t("import.events.joined", { count: m.photoKeys.length, name: m.name }), {
        actions: [{ label: t("common.undo"), onClick: () => void remove(done) }],
      });
    },
    [remove, stage, t, toast],
  );

  const edit = useCallback(
    (key: string, change: DraftEdit) => setEdits((prev) => ({ ...prev, [key]: { ...prev[key], ...change } })),
    [],
  );

  // Offered until taken; a joined event drops out at once, before the photos are asked about again.
  const fits = useMemo(() => matches.filter((m) => !accepted.some((a) => a.tripId === m.id)), [matches, accepted]);
  // Nothing fit, or most photos sit in the small hours: the camera clock may be wrong.
  const timesLookOff =
    offsetHours !== 0 ||
    (answered === `${queryKey}|${offsetHours}` && drafts.length === 0 && fits.length === 0) ||
    smallHours(photos);

  return {
    drafts,
    fits,
    accepted,
    edits,
    busy,
    offsetHours,
    setOffsetHours,
    timesLookOff: timesLookOff && photos.length > 0,
    accept,
    remove,
    join,
    merge,
    split,
    dismiss,
    edit,
  };
}
