// The review queue: photos Lifer filed by itself (captures/identification.ts) wait here, grouped
// by encounter, until the user confirms them or picks another species. Confirmed photos never
// appear. After them come the photos an import set aside, not imported until given a species.
// Fully keyboard driven through the registry's "review" scope.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { api, apiPath, type ApiResponse } from "../api/client";
import Button from "../components/Button";
import EmptyState from "../components/EmptyState";
import PageHeader from "../components/PageHeader";
import ProbableGroupText from "../components/ProbableGroupText";
import ProgressBar from "../components/ProgressBar";
import SpeciesPicker from "../components/SpeciesPicker";
import { useLightbox } from "../components/Lightbox";
import { photoSlide } from "../lib/photoSlide";
import { isTypingTarget } from "../hooks/useKeyboardShortcuts";
import { useModes } from "../hooks/useModes";
import { useViewMode } from "../hooks/useViewMode";
import { useToast } from "../hooks/useToast";
import { holdReviewCount, refreshReviewCount } from "../hooks/useReviewCount";
import ImportCompareView from "../components/importReview/ImportCompareView";
import type { CompareTarget } from "../components/importReview/useImportReview";
import IgnoredPhotos from "./review/IgnoredPhotos";
import LightroomFolders, { useLightroomCatalog } from "../components/LightroomFolders";
import ReviewFolders from "./review/ReviewFolders";
import SetAsideItem from "./review/SetAsideItem";
import VehicleCandidates from "./review/VehicleCandidates";
import {
  fileNameOf,
  folderOf,
  optionsOf,
  previewUrl,
  sameGroup,
  useAddAsGeneral,
  ADD_MODES,
  type AddMode,
  useIgnoreFolders,
  type SetAsideFile,
  type SetAsideOption,
} from "./review/setAside";
import { mapWithConcurrency } from "../lib/concurrency";
import { errorMessage } from "../lib/errorMessage";
import { formatNumber } from "../lib/format";
import { matchAction, matches, matchesChord, KEYMAP, shortcutLabel } from "../lib/keymap";
import { useSpeciesName } from "../lib/speciesName";
import { storedLastRegionId } from "./collection/useCollectionData";

type Queue = ApiResponse<"/identifications/suggested">;
type Encounter = Queue["encounters"][number];
type Suggestion = ApiResponse<"/captures/{id}/suggestions">["suggestions"][number];
type SetAsideList = ApiResponse<"/library/set-aside">;
type Item = { kind: "sighting"; e: Encounter } | { kind: "file"; f: SetAsideFile };

const NO_SIGHTINGS: Queue = { suggestedCount: 0, confirmedCount: 0, encounterCount: 0, encounters: [] };
const LEAST_SURE_BELOW = 95;
const MAX_ALTERNATIVES = 4;
const REVIEW_KEYS = ["reviewConfirm", "reviewPick", "reviewNotSure", "reviewNext", "reviewPrevious"] as const;

const encounterKey = (e: Encounter) => e.captureIds[0] ?? e.speciesId;
// A confirm or "file as" waits this long for Undo before it's sent: as long as its toast stays.
const UNDO_MS = 8000;

// Leaving the page, every request starts now: later ones in a queue would never run.
const atOnce = (opts: RequestInit | undefined, limit: number) => (opts?.keepalive ? Infinity : limit);

const pickIndex = (ev: KeyboardEvent) => KEYMAP.reviewPick.chords.findIndex((c) => matchesChord(ev, c));

function section(e: Encounter): "lifers" | "leastSure" | "rest" {
  if (e.possibleLifer) return "lifers";
  return e.lowestPercent < LEAST_SURE_BELOW ? "leastSure" : "rest";
}

export default function ReviewPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const name = useSpeciesName();
  // Species suggestions and set-aside photos are Wildlife; folders and ignored photos stay.
  const modes = useModes();
  const lightroomCatalog = useLightroomCatalog();
  const wildlife = modes.includes("wildlife");
  // All has no Collection page: its empty state leads to the Library.
  const allView = useViewMode().view === "all";
  const [wildQueue, setQueue] = useState<Queue | null>(null);
  const queue = wildlife ? wildQueue : NO_SIGHTINGS;
  const [files, setFiles] = useState<SetAsideList | null>(null);
  const [doneFiles, setDoneFiles] = useState<Set<string>>(new Set());
  // "All like this in the folder" decided: every photo like each, loaded or still on the server.
  const [doneGroups, setDoneGroups] = useState<SetAsideFile[]>([]);
  const [compare, setCompare] = useState<CompareTarget | null>(null);
  const comparing = useRef(false);
  useEffect(() => {
    comparing.current = compare !== null;
  }, [compare]);
  // "All like this in the folder", ticked for one photo only.
  const [allFor, setAllFor] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [doneKeys, setDoneKeys] = useState<Set<string>>(new Set());
  const [confirmedExtra, setConfirmedExtra] = useState(0);
  const [index, setIndex] = useState(0);
  // Both belong to one encounter; a stale key reads as the defaults.
  const [frameState, setFrameState] = useState<{ key: string | null; i: number }>({ key: null, i: 0 });
  const [altState, setAltState] = useState<{
    key: string | null;
    list: Suggestion[];
    probably?: Suggestion["probably"];
  }>({
    key: null,
    list: [],
  });

  const load = useCallback(() => {
    if (!wildlife) return;
    api
      .get("/identifications/suggested")
      .then((q) => {
        setQueue(q);
        setDoneKeys(new Set());
        setConfirmedExtra(0);
      })
      .catch(() => setFailed(true));
  }, [wildlife]);
  useEffect(load, [load]);
  const loadFiles = useCallback(() => {
    api
      .get(apiPath("/library/set-aside", {}, {}))
      .then((list) => {
        setFiles(list);
        setDoneFiles(new Set());
        setDoneGroups([]);
      })
      .catch(() =>
        setFiles(
          (f) =>
            f ?? { total: 0, files: [], leftOut: { notWildlife: 0, maybeWildlife: 0 }, ignored: 0, ignoredFolders: 0 },
        ),
      );
  }, []);
  useEffect(loadFiles, [loadFiles]);

  const waiting = useMemo(
    () => (queue?.encounters ?? []).filter((e) => !doneKeys.has(encounterKey(e))),
    [queue, doneKeys],
  );
  // Lifer's guesses from the picture, per waiting photo, for those whose folders and keywords named nothing.
  const [guesses, setGuesses] = useState<Record<string, Suggestion[]>>({});
  const waitingFiles = useMemo(
    () =>
      (wildlife ? (files?.files ?? []) : [])
        .filter((f) => !doneFiles.has(f.id) && !doneGroups.some((g) => g.groupKey === f.groupKey))
        .map((f) =>
          f.candidates.length > 0 || !guesses[f.id]?.length
            ? f
            : {
                ...f,
                candidates: guesses[f.id].map((s) => ({
                  id: s.id,
                  scientificName: s.scientific_name,
                  commonName: s.common_name,
                })),
              },
        ),
    [files, doneFiles, doneGroups, guesses, wildlife],
  );
  const items: Item[] = useMemo(
    () => [
      ...waiting.map((e) => ({ kind: "sighting" as const, e })),
      ...waitingFiles.map((f) => ({ kind: "file" as const, f })),
    ],
    [waiting, waitingFiles],
  );
  const item = items[Math.min(index, items.length - 1)] ?? null;
  const current = item?.kind === "sighting" ? item.e : null;
  const currentFile = item?.kind === "file" ? item.f : null;
  // Asked 4 at a time: the photo shown, or every waiting photo while Compare is open.
  const asked = useRef(new Set<string>());
  const guessFor = (compare ? waitingFiles : currentFile ? [currentFile] : [])
    .filter((f) => f.candidates.length === 0 && !f.suggestion)
    .map((f) => f.id)
    .join(",");
  useEffect(() => {
    let live = true;
    const queue = guessFor ? guessFor.split(",") : [];
    const worker = async () => {
      for (let id = queue.shift(); id !== undefined && live; id = queue.shift()) {
        if (asked.current.has(id)) continue;
        asked.current.add(id);
        const r = await api
          .get(apiPath("/library/set-aside/{id}/suggestions", { id }, { regionId: storedLastRegionId() ?? undefined }))
          .catch(() => null);
        if (r?.suggestions.length) setGuesses((g) => ({ ...g, [id]: r.suggestions }));
      }
    };
    for (let i = 0; i < 4; i++) void worker();
    return () => {
      live = false;
    };
  }, [guessFor]);
  const currentKey = current ? encounterKey(current) : null;
  const frame = frameState.key === currentKey ? frameState.i : 0;
  const alternatives = useMemo(() => (altState.key === currentKey ? altState.list : []), [altState, currentKey]);
  const probably = altState.key === currentKey ? altState.probably : undefined;
  const setFrame = (i: number) => setFrameState({ key: currentKey, i });

  // The other likely species, ranked from the encounter's first photo.
  useEffect(() => {
    const first = current?.captureIds[0];
    if (!first) return;
    let live = true;
    api
      .get(apiPath("/captures/{id}/suggestions", { id: first }))
      .then((r) => {
        if (live)
          setAltState({
            key: currentKey,
            list: r.suggestions.filter((s) => s.id !== current.speciesId).slice(0, MAX_ALTERNATIVES),
            probably: r.suggestions[0]?.probably,
          });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the encounter, not its object
  }, [currentKey]);

  const settle = useCallback((e: Encounter, done: boolean) => {
    setDoneKeys((d) => {
      const next = new Set(d);
      if (done) next.add(encounterKey(e));
      else next.delete(encounterKey(e));
      return next;
    });
    setConfirmedExtra((n) => n + (done ? e.captureIds.length : -e.captureIds.length));
  }, []);

  // Each decision moves on at once and is sent once its Undo has passed, or the page is left,
  // closed or reloaded (keepalive, so the request outlives the page).
  const pending = useRef(new Map<string, (opts?: RequestInit) => Promise<unknown>>());
  // All like this decisions: sent after the single ones, which the server must see first, or a photo
  // decided alone could be taken into a group sent at the same time.
  const sendLast = useRef(new Set<string>());
  const flushPending = useCallback(async () => {
    const first = [...pending.current].filter(([key]) => !sendLast.current.has(key));
    await Promise.all(first.map(([, send]) => send()));
    return Promise.all([...pending.current.values()].map((send) => send()));
  }, []);
  useEffect(() => {
    const all = pending.current;
    // shortcut: a closing tab can't wait, so one closed within Undo sends singles and groups at once.
    const leave = () => all.forEach((send) => void send({ keepalive: true }));
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      void flushPending();
    };
  }, [flushPending]);
  const decide = useCallback(
    (
      key: string,
      count: number,
      mark: (done: boolean) => void,
      message: string,
      run: (opts?: RequestInit) => Promise<unknown>,
      last = false,
    ) => {
      if (last) sendLast.current.add(key);
      else sendLast.current.delete(key);
      // Decided again while the first is pending (it came back on a reload): send that one now.
      void pending.current.get(key)?.();
      mark(true);
      // The nav's count drops with the queue, not as the server gets through them.
      const release = holdReviewCount(count);
      const send = (opts?: RequestInit) => {
        clearTimeout(timer);
        pending.current.delete(key);
        return run(opts).finally(() => release(true));
      };
      const timer = setTimeout(() => void send(), UNDO_MS);
      pending.current.set(key, send);
      const undo = () => {
        // Sent early to load the next ones, or because another failed.
        if (!pending.current.has(key)) {
          toast.info(t("review.alreadySent"));
          return;
        }
        clearTimeout(timer);
        pending.current.delete(key);
        mark(false);
        release(false);
      };
      // In Compare, as on the Import page, confirming just moves on: a notice would cover its buttons.
      if (!comparing.current)
        toast.show(message, { tone: "success", actions: [{ label: t("common.undo"), onClick: undo }] });
    },
    [toast, t],
  );
  const decideSighting = useCallback(
    (e: Encounter, message: string, run: (opts?: RequestInit) => Promise<unknown>) =>
      decide(encounterKey(e), e.captureIds.length, (done) => settle(e, done), message, run),
    [decide, settle],
  );

  const confirm = useCallback(
    (e: Encounter) =>
      decideSighting(
        e,
        t("review.confirmed", {
          count: e.captureIds.length,
          formatted: formatNumber(e.captureIds.length),
          name: name({ commonName: e.commonName, scientificName: e.scientificName }),
        }),
        (opts) =>
          api.post("/identifications/confirm", { captureIds: e.captureIds }, opts).catch(() => {
            toast.error(t("review.confirmFailed"));
            void flushPending().then(load);
          }),
      ),
    [decideSighting, name, toast, t, load, flushPending],
  );

  // Another species for the whole encounter: a suggestion, or any species picked by hand.
  const fileAs = useCallback(
    (e: Encounter, speciesId: string, label: string) =>
      decideSighting(e, t("review.filedAs", { count: e.captureIds.length, name: label }), (opts) =>
        mapWithConcurrency(e.captureIds, atOnce(opts, 4), (id) =>
          api.patch(apiPath("/captures/{id}/reassign", { id }), { speciesId }, opts),
        ).catch(() => {
          toast.error(t("review.fileFailed", { name: label }));
          void flushPending().then(load);
        }),
      ),
    [decideSighting, toast, t, load, flushPending],
  );
  const fileAsSuggestion = useCallback(
    (e: Encounter, s: Suggestion) =>
      fileAs(e, s.id, name({ commonName: s.common_name, scientificName: s.scientific_name })),
    [fileAs, name],
  );

  // A set-aside photo, or every one like it in its folder (`like`): imported as a species, or ignored.
  const markFiles = useCallback(
    (some: SetAsideFile[], like?: SetAsideFile) => (done: boolean) => {
      setDoneFiles((d) => {
        const next = new Set(d);
        for (const f of some) {
          if (done) next.add(f.id);
          else next.delete(f.id);
        }
        return next;
      });
      if (like) setDoneGroups((g) => (done ? [...g, like] : g.filter((x) => x !== like)));
    },
    [],
  );
  const failedFiles = useCallback(
    (err: unknown, fallback: string) => {
      toast.error(errorMessage(err, fallback));
      void flushPending().then(loadFiles);
    },
    [toast, flushPending, loadFiles],
  );
  const importFiles = useCallback(
    (some: SetAsideFile[], option: SetAsideOption, like?: SetAsideFile) => {
      const species = name(option.kind === "species" ? option.species : option.suggestion);
      const count = like?.groupSize ?? some.length;
      // The server finds every photo like it, the unloaded ones too.
      const which = like ? { like: like.id } : null;
      decide(
        `files:${some[0].id}`,
        count,
        markFiles(some, like),
        t("settings.reimport.review.imported", { count, species }),
        (opts) =>
          (option.kind === "species"
            ? api
                .post(
                  "/library/set-aside/import",
                  { ...(which ?? { ids: some.map((f) => f.id) }), speciesId: option.species.id },
                  opts,
                )
                .then((res) => ({ imported: res.imported, gone: res.gone, queued: res.queued }))
            : api
                .post(
                  "/library/reimport/assign",
                  {
                    ...(which ?? { contentHashes: some.map((f) => f.contentHash) }),
                    inatTaxonId: option.suggestion.inatTaxonId,
                    scientificName: option.suggestion.scientificName,
                  },
                  opts,
                )
                .then((res) => ({ imported: res.assigned, gone: res.gone, queued: res.queued }))
          ).then(
            ({ imported, gone, queued }) => {
              // Importing in the background: one that fails comes back in the list.
              if (queued !== undefined) return;
              // An unplugged drive or a file in use imports nothing: those come back in the list.
              const waiting = some.length - imported - gone;
              if (waiting <= 0 && gone === 0) return;
              if (waiting > 0) toast.info(t("review.setAside.notImported", { count: waiting }));
              if (gone > 0) toast.info(t("review.setAside.gone", { count: gone }));
              void flushPending().then(loadFiles);
            },
            (err: unknown) => failedFiles(err, t("settings.reimport.review.importFailed")),
          ),
        !!like,
      );
    },
    [decide, markFiles, failedFiles, name, t, toast, flushPending, loadFiles],
  );
  const ignoreFiles = useCallback(
    (some: SetAsideFile[], like?: SetAsideFile) =>
      decide(
        `files:${some[0].id}`,
        like?.groupSize ?? some.length,
        markFiles(some, like),
        t("review.setAside.ignored", { count: like?.groupSize ?? some.length }),
        async (opts) => {
          try {
            if (like) await api.post("/library/ignore", { like: like.id }, opts);
            else
              await mapWithConcurrency(some, atOnce(opts, 1), (f) =>
                api.post("/library/ignore", { contentHash: f.contentHash }, opts),
              );
          } catch (err) {
            failedFiles(err, t("settings.reimport.review.ignoreFailed"));
          }
        },
        !!like,
      ),
    [decide, markFiles, failedFiles, t],
  );

  const { add: addAsGeneral } = useAddAsGeneral(
    useCallback(() => void flushPending().then(loadFiles), [flushPending, loadFiles]),
  );
  // shortcut: a group adds only its loaded photos; send `like` once the server takes it for a mode.
  const addToMode = useCallback(
    (some: SetAsideFile[], mode: AddMode) => {
      markFiles(some)(true);
      void addAsGeneral({ ids: some.map((f) => f.id) }, mode);
    },
    [markFiles, addAsGeneral],
  );
  const addModes = ADD_MODES.filter((m) => modes.includes(m));

  // The loaded sightings are done but more wait on the server: send what's pending, then fetch them.
  const more = !!queue && queue.encounterCount > queue.encounters.length;
  useEffect(() => {
    if (!more || waiting.length > 0) return;
    void flushPending().then(load);
  }, [more, waiting.length, load, flushPending]);
  // Photos decided with "All like this" that aren't loaded: the server has them.
  const unloadedDone = (list: SetAsideFile[]) =>
    doneGroups.reduce((n, g) => n + Math.max(0, g.groupSize - list.filter((f) => f.groupKey === g.groupKey).length), 0);
  // At the last loaded set-aside photo, or past it, with more on the server: the next page by path,
  // so photos decided but not yet sent never shift it. The total stays the one first read.
  const moreFiles = wildlife && !!files && files.total - unloadedDone(files.files) > files.files.length;
  const loadingFiles = useRef(false);
  const [moreFilesFailed, setMoreFilesFailed] = useState<unknown>(null);
  const atLastFile = waitingFiles.length === 0 || (!!currentFile && currentFile === waitingFiles.at(-1));
  useEffect(() => {
    const after = files?.files.at(-1)?.path;
    if (!moreFiles || !atLastFile || !after || loadingFiles.current || moreFilesFailed != null) return;
    loadingFiles.current = true;
    const page = () => api.get(apiPath("/library/set-aside", {}, { after }));
    void page()
      // A whole page of a group decided with All like this: the server lists it until it's sent,
      // so send it now rather than fetch every page of it. Undo lasts until then.
      .then((next) =>
        next.files.length > 0 && next.files.every((f) => doneGroups.some((g) => g.groupKey === f.groupKey))
          ? flushPending().then(page)
          : next,
      )
      .then((next) =>
        setFiles((have) => {
          if (!have) return next;
          const known = new Set(have.files.map((f) => f.id));
          const files = [...have.files, ...next.files.filter((f) => !known.has(f.id))];
          // None left past the last one: the rest went while this page was open.
          return { ...have, total: next.files.length === 0 ? files.length + unloadedDone(files) : have.total, files };
        }),
      )
      .catch((err: unknown) => setMoreFilesFailed(err ?? new Error()))
      .finally(() => {
        loadingFiles.current = false;
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unloadedDone reads doneGroups, which moreFiles follows
  }, [moreFiles, atLastFile, files, moreFilesFailed]);
  const viewer = useLightbox();
  const filesChanged = useCallback(() => {
    refreshReviewCount();
    void flushPending().then(loadFiles);
  }, [flushPending, loadFiles]);
  const ignoreFolders = useIgnoreFolders(filesChanged);

  const notSure = useCallback(() => {
    setIndex((i) => (items.length === 0 ? 0 : (i + 1) % items.length));
  }, [items.length]);

  const fileGroup = useMemo(
    () => (currentFile ? waitingFiles.filter((f) => sameGroup(f, currentFile)) : []),
    [currentFile, waitingFiles],
  );
  // The server's count, unless the species offered are Lifer's guesses for this photo alone.
  const serverGroup = !!currentFile && !guesses[currentFile.id]?.length;
  const groupSize = serverGroup ? currentFile.groupSize : fileGroup.length;
  const allInGroup = !!currentFile && allFor === currentFile.id && groupSize > 1;
  const like = allInGroup && serverGroup ? currentFile : undefined;
  const actOn = useMemo(
    () => (allInGroup ? fileGroup : currentFile ? [currentFile] : []),
    [allInGroup, fileGroup, currentFile],
  );
  const openCompare = useCallback(() => {
    if (currentFile) setCompare({ key: currentFile.id, group: allInGroup ? fileGroup.map((f) => f.id) : null });
  }, [currentFile, allInGroup, fileGroup]);

  useEffect(() => {
    function onKeyDown(ev: KeyboardEvent) {
      // A ticked checkbox keeps focus but takes no typing, so the keys still work from it.
      const typing = isTypingTarget(ev.target) && (ev.target as HTMLInputElement).type !== "checkbox";
      if (ev.defaultPrevented || ev.isComposing || typing || !item || compare) return;
      if (currentFile && matches(ev, "compareImport")) {
        ev.preventDefault();
        openCompare();
        return;
      }
      const action = matchAction(ev, REVIEW_KEYS);
      if (!action) return;
      ev.preventDefault();
      const options = currentFile ? optionsOf(currentFile) : [];
      if (action === "reviewNotSure") notSure();
      else if (action === "reviewNext") setIndex((i) => Math.min(i + 1, items.length - 1));
      else if (action === "reviewPrevious") setIndex((i) => Math.max(i - 1, 0));
      else if (currentFile) {
        // Enter imports only when there's one species to import as; with several, a number picks.
        const n = action === "reviewConfirm" ? (options.length === 1 ? 0 : -1) : pickIndex(ev);
        if (options[n]) importFiles(actOn, options[n]!, like);
      } else if (current) {
        const n = action === "reviewConfirm" ? 0 : pickIndex(ev);
        if (n === 0) confirm(current);
        else if (alternatives[n - 1]) fileAsSuggestion(current, alternatives[n - 1]!);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    item,
    current,
    currentFile,
    compare,
    actOn,
    like,
    confirm,
    fileAsSuggestion,
    importFiles,
    openCompare,
    notSure,
    alternatives,
    items.length,
  ]);

  if (failed)
    return (
      <main className="space-y-section p-page">
        <EmptyState title={t("review.loadFailed")} action={{ label: t("common.retry"), onClick: load }} />
      </main>
    );
  if (!queue || !files) return null;

  const total = queue.confirmedCount + queue.suggestedCount;
  const confirmed = queue.confirmedCount + confirmedExtra;
  // No actions, no bar: an empty one would sit above the page.
  const hasActions =
    (wildlife && files.total > 0) || !!lightroomCatalog || files.ignored > 0 || files.ignoredFolders > 0;
  const header = (
    <PageHeader
      topLevel
      title={t("review.title")}
      actions={
        hasActions && (
          <>
            {wildlife && files.total > 0 && <ReviewFolders onIgnore={(paths) => void ignoreFolders(paths)} />}
            <LightroomFolders onChanged={filesChanged} />
            {(files.ignored > 0 || files.ignoredFolders > 0) && (
              <IgnoredPhotos count={files.ignored} onChanged={filesChanged} />
            )}
          </>
        )
      }
    >
      {/* Only while there's something left to confirm: a full bar says nothing. */}
      {confirmed < total && (
        <div className="flex max-w-md flex-col gap-1.5">
          <p className="text-callout text-muted">
            {t("review.progress", { confirmed: formatNumber(confirmed), total: formatNumber(total) })}
          </p>
          <ProgressBar value={confirmed / total} determinate label={t("review.title")} />
        </div>
      )}
    </PageHeader>
  );

  if (!item && moreFiles && moreFilesFailed != null)
    return (
      <main className="space-y-section p-page">
        {header}
        <EmptyState
          title={t("review.loadFailed")}
          error={moreFilesFailed}
          action={{ label: t("common.retry"), onClick: () => setMoreFilesFailed(null) }}
        />
      </main>
    );
  // The next page is on its way: an empty state now would be wrong.
  if (!item && (moreFiles || more)) return <main className="space-y-section p-page">{header}</main>;
  if (!item)
    return (
      <main className="space-y-section p-page">
        {header}
        <VehicleCandidates
          whenNothing={
            <EmptyState
              title={t("review.emptyTitle")}
              description={
                wildlife
                  ? t("review.emptyDescription")
                  : // The buttons it points to show only when something was ignored.
                    files?.ignored || files?.ignoredFolders
                    ? t("review.emptyDescriptionNoWildlife")
                    : undefined
              }
              action={
                wildlife && !allView
                  ? { label: t("review.toCollection"), onClick: () => navigate("/") }
                  : { label: t("review.toLibrary"), onClick: () => navigate("/gallery") }
              }
            />
          }
        />
      </main>
    );

  const currentIndex = current ? waiting.indexOf(current) : -1;
  const photoIds = current?.photoIds ?? [];
  const shownPhoto = current ? (photoIds[frame] ?? current.coverPhotoId) : null;
  const sections = (["lifers", "leastSure", "rest"] as const)
    .map((s) => ({ s, items: waiting.filter((e) => section(e) === s) }))
    .filter((g) => g.items.length > 0);
  const label = current ? name({ commonName: current.commonName, scientificName: current.scientificName }) : "";
  const rowClass = (on: boolean) =>
    `flex w-full flex-col items-start rounded-control px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
      on ? "bg-accent/15" : "hover:bg-line"
    }`;
  const filesLeft = Math.max(
    0,
    files.total -
      unloadedDone(files.files) -
      files.files.filter((f) => doneFiles.has(f.id) || doneGroups.some((g) => g.groupKey === f.groupKey)).length,
  );
  const sectionTitle = {
    lifers: t("review.section.lifers"),
    leastSure: t("review.section.leastSure"),
    rest: t("review.section.rest"),
  };

  return (
    <main className="flex min-h-0 flex-1 flex-col space-y-section p-page">
      {header}
      <VehicleCandidates />
      <div className="flex min-h-0 flex-1 flex-col gap-6 md:flex-row">
        <nav aria-label={t("review.listLabel")} className="max-h-64 shrink-0 overflow-y-auto md:max-h-none md:w-72">
          {sections.map(({ s, items }) => (
            <section key={s} className="mb-4">
              <h2 className="mb-1 px-2 text-footnote font-semibold uppercase tracking-wide text-muted">
                {sectionTitle[s]}
              </h2>
              <ul className="flex flex-col gap-0.5">
                {items.map((e) => {
                  const on = e === current;
                  return (
                    <li key={encounterKey(e)}>
                      {/* raw-control: a list row that selects an encounter, styled like the sidebar's rows. */}
                      <button
                        type="button"
                        aria-current={on || undefined}
                        onClick={() => setIndex(waiting.indexOf(e))}
                        className={rowClass(on)}
                      >
                        <span className="text-callout text-ink [overflow-wrap:anywhere]">
                          {name({ commonName: e.commonName, scientificName: e.scientificName })}
                        </span>
                        <span className="text-footnote text-muted">
                          {t("review.rowMeta", {
                            count: e.count,
                            formatted: formatNumber(e.count),
                            percent: e.lowestPercent,
                          })}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {queue.encounterCount > queue.encounters.length && (
            <p className="px-2 text-footnote text-muted">
              {t("review.more", { count: queue.encounterCount - queue.encounters.length })}
            </p>
          )}
          {waitingFiles.length > 0 && (
            <section className="mb-4">
              <h2 className="mb-1 px-2 text-footnote font-semibold uppercase tracking-wide text-muted">
                {t("review.section.setAside")}
              </h2>
              <ul className="flex flex-col gap-0.5">
                {waitingFiles.map((f) => {
                  const on = f === currentFile;
                  return (
                    <li key={f.id}>
                      {/* raw-control: a list row that selects a photo, styled like the sighting rows. */}
                      <button
                        type="button"
                        aria-current={on || undefined}
                        onClick={() => setIndex(waiting.length + waitingFiles.indexOf(f))}
                        title={f.path}
                        className={rowClass(on)}
                      >
                        <span className="text-callout text-ink [overflow-wrap:anywhere]">{fileNameOf(f.path)}</span>
                        <span className="w-full truncate text-footnote text-muted">{fileNameOf(folderOf(f.path))}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {filesLeft > waitingFiles.length && (
                <p className="px-2 text-footnote text-muted">
                  {t("review.setAside.more", { count: filesLeft - waitingFiles.length })}
                </p>
              )}
            </section>
          )}
        </nav>

        {currentFile && (
          <SetAsideItem
            file={currentFile}
            groupSize={groupSize}
            allInGroup={allInGroup}
            onAllInGroup={(all) => setAllFor(all ? currentFile.id : null)}
            onImport={(o) => importFiles(actOn, o, like)}
            onCompare={openCompare}
            onNotSure={notSure}
            onIgnore={() => ignoreFiles(actOn, like)}
            onIgnoreFolder={() => void ignoreFolders([folderOf(currentFile.path)])}
            onAddToMode={addModes.length > 0 ? { modes: addModes, add: (mode) => addToMode(actOn, mode) } : undefined}
            position={waitingFiles.indexOf(currentFile) + 1}
            total={filesLeft}
          />
        )}
        {current && (
          <section aria-label={label} className="flex min-w-0 flex-1 flex-col gap-4">
            {/* Fixed frame, letterboxed, so the layout holds still between photos. Opens full size. */}
            {/* raw-control: the whole frame is the button that opens the viewer. */}
            <button
              type="button"
              aria-label={label}
              disabled={!shownPhoto}
              onClick={() => {
                const ids = photoIds.flatMap((id) => (id ? [id] : []));
                const all = ids.length > 0 ? ids : [shownPhoto!];
                viewer.open(
                  all.map((photoId) => photoSlide({ photoId })),
                  all.indexOf(shownPhoto!),
                );
              }}
              className="flex h-[55vh] min-h-64 cursor-zoom-in items-center justify-center overflow-hidden rounded-panel bg-surround focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              {shownPhoto && (
                <img
                  key={shownPhoto}
                  src={`/api/photos/${shownPhoto}/display`}
                  alt=""
                  className="max-h-full max-w-full object-contain"
                />
              )}
            </button>
            {viewer.node}
            {photoIds.length > 1 && (
              <div
                className="flex gap-1.5 overflow-x-auto pb-1"
                aria-label={t("review.frames", { count: current.count })}
              >
                {photoIds.map((id, i) =>
                  id ? (
                    // raw-control: a filmstrip thumbnail that picks the frame shown above.
                    <button
                      type="button"
                      key={id}
                      onClick={() => setFrame(i)}
                      aria-label={t("review.frame", { n: i + 1 })}
                      className={`h-16 w-16 shrink-0 overflow-hidden rounded-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                        i === frame ? "outline-2 outline-accent" : "opacity-80 hover:opacity-100"
                      }`}
                    >
                      <img
                        src={`/api/photos/${id}/thumb`}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    </button>
                  ) : null,
                )}
              </div>
            )}

            <div className="flex flex-col gap-3">
              <h2 className="text-title-2 font-semibold text-ink [overflow-wrap:anywhere]">{label}</h2>
              <p className="text-callout text-muted">
                {t("review.encounterMeta", {
                  count: current.count,
                  formatted: formatNumber(current.count),
                  percent: current.lowestPercent,
                })}
              </p>
              {/* Display only: the buttons below still file a species, never the genus. */}
              {probably && (
                <p className="text-callout text-muted wrap-anywhere">
                  <ProbableGroupText group={probably} />
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => confirm(current)}>
                  {t("review.confirm", {
                    count: current.captureIds.length,
                    formatted: formatNumber(current.captureIds.length),
                  })}
                </Button>
                {alternatives.map((s, i) => (
                  <Button key={s.id} variant="secondary" onClick={() => fileAsSuggestion(current, s)}>
                    {t("review.alternative", {
                      n: i + 2,
                      name: name({ commonName: s.common_name, scientificName: s.scientific_name }),
                      percent: s.matchPercent ?? 0,
                    })}
                  </Button>
                ))}
                <Button variant="ghost" onClick={notSure}>
                  {t("review.notSure")}
                </Button>
              </div>
              {/* None of the suggestions: any species, filed the same way. */}
              <div className="w-72 max-w-full">
                <SpeciesPicker
                  key={currentKey}
                  ariaLabel={t("review.otherSpecies")}
                  placeholder={t("import.rows.typeSpecies")}
                  regionId={current.regionId}
                  onSelect={(r) => fileAs(current, r.id, name(r))}
                />
              </div>
              <p className="text-footnote text-muted">
                {t("review.keys", {
                  confirm: shortcutLabel("reviewConfirm"),
                  notSure: shortcutLabel("reviewNotSure"),
                  position: currentIndex + 1,
                  total: formatNumber(queue.encounterCount - doneKeys.size),
                })}
              </p>
            </div>
          </section>
        )}
      </div>
      {compare && (
        <ImportCompareView
          rows={waitingFiles.map((f) => ({
            key: f.id,
            speciesId: null,
            speciesLabel: null,
            suggestions: f.candidates.map((c) => ({
              id: c.id,
              scientific_name: c.scientificName,
              common_name: c.commonName,
              score: 0,
            })),
          }))}
          target={compare}
          regionId={null}
          photoUrl={(r) => previewUrl(waitingFiles.find((f) => f.id === r.key)!)}
          nameOf={(r) => fileNameOf(waitingFiles.find((f) => f.id === r.key)?.path ?? "")}
          onConfirm={(keys, species) =>
            importFiles(
              waitingFiles.filter((f) => keys.includes(f.id)),
              {
                kind: "species",
                species: { id: species.id, scientificName: species.scientific_name, commonName: species.common_name },
              },
            )
          }
          onClose={() => setCompare(null)}
        />
      )}
    </main>
  );
}
