// Photos an import set aside because it couldn't settle their species (none, or several). Lifer
// tries them again by itself when its matching or catalog improves; what still doesn't settle waits
// in Review, which this row links to. Photos an import left out as showing no wildlife are listed
// here, collapsed, to import anyway.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { api, apiPath, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import Chevron from "../../components/Chevron";
import SearchInput from "../../components/SearchInput";
import { useLightbox } from "../../components/Lightbox";
import { useToast } from "../../hooks/useToast";
import { useLatest } from "../../hooks/useLatest";
import { refreshReviewCount } from "../../hooks/useReviewCount";
import { errorMessage } from "../../lib/errorMessage";
import { ignore } from "../../lib/ignore";
import { useModes } from "../../hooks/useModes";
import { ADD_COPY, ADD_MODES, fileNameOf, useAddAsGeneral } from "../review/setAside";
import { SettingRow } from "./shared";

/** Location state that opens the photos left out as not wildlife at this group (an import summary's link). */
export const OPEN_LEFT_OUT = "openLeftOut";
type LeftOutKind = "notWildlife" | "maybeWildlife";
const LEFT_OUT_LABEL = {
  notWildlife: "settings.reimport.leftOut.notWildlife",
  maybeWildlife: "settings.reimport.leftOut.maybeWildlife",
} as const;

type SetAsideList = ApiResponse<"/library/set-aside">;

/** The Settings > Library rows: how many photos wait in Review for a species, and the photos left
 *  out as not wildlife. `reloadKey` changes when an import ends, since it may have set more aside. */
export default function SetAsideRow({ reloadKey }: { reloadKey: unknown }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [list, setList] = useState<SetAsideList | null>(null);

  const load = useCallback(
    () =>
      api
        .get(apiPath("/library/set-aside", {}, {}))
        .then(setList)
        .catch(ignore("Couldn't load the photos set aside")),
    [],
  );
  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  if (!list) return null;
  const leftOut = list.leftOut.notWildlife + list.leftOut.maybeWildlife;
  return (
    <>
      {list.total > 0 && (
        <SettingRow
          label={t("settings.reimport.setAside.label")}
          description={t("settings.reimport.setAside.description", { count: list.total })}
          control={
            <Button variant="secondary" size="sm" onClick={() => navigate("/review")}>
              {t("settings.reimport.unmatched.review")}
            </Button>
          }
        />
      )}
      {leftOut > 0 && <LeftOutRow counts={list.leftOut} total={leftOut} onChanged={load} />}
    </>
  );
}

/** Photos a folder import left out as showing no wildlife: sure, and maybe (a distant bird in a
 *  landscape), each collapsed until opened, filterable, any of them imported anyway. */
function LeftOutRow({
  counts,
  total,
  onChanged,
}: {
  counts: Record<LeftOutKind, number>;
  total: number;
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const asked = (location.state as Record<string, unknown> | null)?.[OPEN_LEFT_OUT] as LeftOutKind | undefined;
  const [shown, setShown] = useState<LeftOutKind | null>(asked ?? null);
  const [linkedAt, setLinkedAt] = useState(location.key);
  const rowRef = useRef<HTMLDivElement>(null);
  // An import summary on this page links here: opened at that group and brought into view.
  if (asked && linkedAt !== location.key) {
    setLinkedAt(location.key);
    setShown(asked);
  }
  useEffect(() => {
    if (asked) rowRef.current?.scrollIntoView?.({ block: "start" });
  }, [asked, location.key]);
  const kinds: LeftOutKind[] = ["notWildlife", "maybeWildlife"];
  return (
    <div ref={rowRef}>
      <SettingRow
        label={t("settings.reimport.leftOut.label")}
        description={t("settings.reimport.leftOut.description", { count: total })}
      >
        {kinds
          .filter((k) => counts[k] > 0)
          .map((kind) => (
            <div key={kind} className="space-y-2">
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={shown === kind}
                onClick={() => setShown((v) => (v === kind ? null : kind))}
              >
                <Chevron open={shown === kind} />
                {t("settings.reimport.leftOut.groupCount", {
                  label: t(LEFT_OUT_LABEL[kind]),
                  count: counts[kind],
                })}
              </Button>
              {shown === kind && <LeftOutList kind={kind} onChanged={onChanged} />}
            </div>
          ))}
      </SettingRow>
    </div>
  );
}

function LeftOutList({ kind, onChanged }: { kind: LeftOutKind; onChanged: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const toast = useToast();
  const viewer = useLightbox();
  const [query, setQuery] = useState("");
  // Each list keeps the filter it answered, so a late answer for an old filter is dropped.
  const [list, setList] = useState<(SetAsideList & { q: string }) | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const q = query.trim();
  const currentQ = useLatest(q);
  const modes = useModes();
  const addModes = ADD_MODES.filter((m) => modes.includes(m));

  const fetchPage = useCallback(
    (forQ: string, offset: number) =>
      api.get(apiPath("/library/set-aside", {}, { kind, offset, q: forQ || undefined })),
    [kind],
  );
  const load = useCallback(
    () =>
      fetchPage(q, 0)
        .then((res) => {
          if (currentQ.current === q) setList({ ...res, q });
        })
        .catch(ignore("Couldn't load the photos left out")),
    [fetchPage, q, currentQ],
  );
  // Typing filters after a pause, not on every key.
  useEffect(() => {
    const timer = setTimeout(() => void load(), 250);
    return () => clearTimeout(timer);
  }, [load]);

  async function more() {
    if (!list) return;
    setLoadingMore(true);
    try {
      const next = await fetchPage(list.q, list.files.length);
      setList((now) => (now?.q === list.q ? { ...next, q: list.q, files: [...now.files, ...next.files] } : now));
    } catch {
      // The button stays for another try.
    } finally {
      setLoadingMore(false);
    }
  }

  async function importAnyway(key: string, body: { ids: string[] } | { kind: LeftOutKind }) {
    setBusy(key);
    let queued = 0;
    let failed = false;
    const batchIds: string[] = [];
    try {
      // The server takes 500 ids a call.
      const parts =
        "ids" in body
          ? Array.from({ length: Math.ceil(body.ids.length / 500) }, (_, i) => ({
              ids: body.ids.slice(i * 500, i * 500 + 500),
            }))
          : [body];
      for (const part of parts) {
        const res = await api.post("/library/set-aside/import-anyway", part);
        queued += res.queued;
        if (res.batchId) batchIds.push(res.batchId);
      }
    } catch (err) {
      toast.error(errorMessage(err, t("settings.reimport.leftOut.failed")));
      failed = true;
    }
    try {
      // Earlier parts that went still get their Undo.
      if (failed && batchIds.length === 0) return;
      const undo = async () => {
        try {
          let restored = 0;
          for (const batchId of batchIds)
            restored += (await api.post(apiPath("/library/set-aside/import-anyway/{batchId}/undo", { batchId })))
              .restored;
          toast.success(t("settings.reimport.leftOut.undone", { count: restored }));
        } catch (err) {
          toast.error(errorMessage(err, t("settings.reimport.leftOut.undoFailed")));
        }
        refreshReviewCount();
        await Promise.all([load(), onChanged()]);
      };
      toast.show(t("settings.reimport.leftOut.queued", { count: queued }), {
        tone: "success",
        ...(batchIds.length > 0 && { actions: [{ label: t("common.undo"), onClick: () => void undo() }] }),
      });
      refreshReviewCount();
      await Promise.all([load(), onChanged()]);
    } finally {
      setBusy(null);
    }
  }

  const reload = useCallback(() => void Promise.all([load(), onChanged()]), [load, onChanged]);
  const general = useAddAsGeneral(reload);
  const files = list?.files ?? [];
  // What the list shows, not the box as typed: the button acts on what's on screen.
  const filtered = !!list?.q;
  const slides = files.map((f) => ({ url: `/api/library/set-aside/${f.id}/preview`, caption: f.path }));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder={t("settings.reimport.leftOut.filter")}
          aria-label={t("settings.reimport.leftOut.filter")}
          className="min-w-0 flex-1 basis-56"
        />
        {list && list.total > 0 && (
          <Button
            size="sm"
            variant="secondary"
            disabled={busy !== null}
            loading={busy === kind}
            onClick={() => void importAnyway(kind, filtered ? { ids: files.map((f) => f.id) } : { kind })}
          >
            {filtered
              ? t("settings.reimport.leftOut.importShown", { count: files.length })
              : t("settings.reimport.leftOut.importAll", { count: list.total })}
          </Button>
        )}
        {list &&
          list.total > 0 &&
          addModes.map((mode) => (
            <Button
              key={mode}
              size="sm"
              variant="secondary"
              disabled={busy !== null || general.adding}
              loading={general.addingTo === mode}
              onClick={() => void general.add(filtered ? { ids: files.map((f) => f.id) } : { kind }, mode)}
            >
              {filtered
                ? t(ADD_COPY[mode].shown, { count: files.length })
                : t(ADD_COPY[mode].all, { count: list.total })}
            </Button>
          ))}
      </div>
      {list && list.total === 0 && <p className="text-footnote text-muted">{t("settings.reimport.leftOut.none")}</p>}
      <ul
        className="grid max-h-[36rem] grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-3 overflow-y-auto"
        aria-label={t(LEFT_OUT_LABEL[kind])}
      >
        {files.map((f, i) => (
          <li key={f.id} className="min-w-0 space-y-1">
            {/* raw-control: a thumbnail that opens the file full size. */}
            <button
              type="button"
              onClick={() => viewer.open(slides, i)}
              aria-label={t("settings.reimport.review.openPreview", { file: fileNameOf(f.path) })}
              className="block w-full rounded-badge"
            >
              <img
                src={slides[i].url}
                alt=""
                loading="lazy"
                className="aspect-square w-full rounded-badge bg-surface-muted object-cover"
                onError={(e) => {
                  (e.target as HTMLImageElement).style.visibility = "hidden";
                }}
              />
            </button>
            <p className="truncate text-footnote text-ink" title={f.path}>
              {fileNameOf(f.path)}
            </p>
            {f.looksLike && (
              <p className="truncate text-caption text-muted">
                {t("settings.reimport.leftOut.looksLike", { what: f.looksLike })}
              </p>
            )}
            <Button
              size="sm"
              variant="link"
              disabled={busy !== null}
              loading={busy === f.id}
              onClick={() => void importAnyway(f.id, { ids: [f.id] })}
            >
              {t("settings.reimport.leftOut.importAnyway")}
            </Button>
            {addModes.map((mode) => (
              <Button
                key={mode}
                size="sm"
                variant="link"
                disabled={busy !== null || general.adding}
                onClick={() => void general.add({ ids: [f.id] }, mode)}
              >
                {t(ADD_COPY[mode].one)}
              </Button>
            ))}
          </li>
        ))}
      </ul>
      {list && files.length < list.total && (
        <Button size="sm" variant="secondary" onClick={() => void more()} loading={loadingMore}>
          {t("settings.reimport.setAside.more", { count: list.total - files.length })}
        </Button>
      )}
      {viewer.node}
    </div>
  );
}
