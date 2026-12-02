// Photos an import set aside because it couldn't settle their species (none, or several). Lifer
// tries them again by itself when its matching or catalog improves; what still doesn't settle waits
// here: pick one of the species it could be, choose another, or ignore it. Photos an import left out
// as showing no wildlife are listed apart, collapsed, to import anyway.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { api, apiPath, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import Chevron from "../../components/Chevron";
import SearchInput from "../../components/SearchInput";
import FolderPath from "../../components/FolderPath";
import { useLightbox } from "../../components/Lightbox";
import SpeciesPicker from "../../components/SpeciesPicker";
import { useToast } from "../../hooks/useToast";
import { refreshReviewCount } from "../../hooks/useReviewCount";
import { errorMessage } from "../../lib/errorMessage";
import { formatList } from "../../lib/format";
import { ignore } from "../../lib/ignore";
import { useSpeciesName } from "../../lib/speciesName";
import { SettingRow } from "./shared";

/** Location state that opens the list (the Review page's link). */
export const OPEN_SET_ASIDE = "openSetAside";
/** Location state that opens the photos left out as not wildlife at this group (an import summary's link). */
export const OPEN_LEFT_OUT = "openLeftOut";
type LeftOutKind = "notWildlife" | "maybeWildlife";
const LEFT_OUT_LABEL = {
  notWildlife: "settings.reimport.leftOut.notWildlife",
  maybeWildlife: "settings.reimport.leftOut.maybeWildlife",
} as const;

type SetAsideList = ApiResponse<"/library/set-aside">;
export type SetAsideFile = SetAsideList["files"][number];
type Suggestion = NonNullable<SetAsideFile["suggestion"]>;

// More than this many candidates and the rest are reached through Choose species.
const MAX_PICKS = 3;

const folderOf = (p: string) => p.replace(/[\\/][^\\/]*$/, "");
const fileNameOf = (p: string) => p.slice(folderOf(p).length + 1) || p;

interface Group {
  key: string;
  why: string;
  files: SetAsideFile[];
}

// One block per folder and reason: a folder of photos tagged the same way is usually one species,
// so it's settled with one click, and a photo that differs is settled on its own line.
export function SetAsideList({ files, onChanged }: { files: SetAsideFile[]; onChanged: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const toast = useToast();
  const speciesName = useSpeciesName();
  const viewer = useLightbox();
  // The button acting now, so every other one waits.
  const [busy, setBusy] = useState<string | null>(null);
  // The group or photo choosing a species in the picker.
  const [choosing, setChoosing] = useState<string | null>(null);
  const previewUrl = (f: SetAsideFile) => `/api/library/set-aside/${f.id}/preview`;
  const slides = files.map((f) => ({ url: previewUrl(f), caption: f.path }));

  function why(f: SetAsideFile): string {
    if (f.status === "ambiguous" && f.candidates.length > 1)
      return f.matchedTags.length > 0
        ? t("settings.reimport.setAside.whyTagged", { tags: formatList(f.matchedTags), count: f.candidates.length })
        : t("settings.reimport.setAside.whyName", { count: f.candidates.length });
    if (f.suggestion)
      return t(f.suggestion.exact ? "settings.reimport.review.looksLike" : "settings.reimport.review.maybe", {
        species: speciesName(f.suggestion),
      });
    return f.keywords.length > 0
      ? t("settings.reimport.setAside.whyUnknown", { tags: formatList(f.keywords.slice(0, 3)) })
      : t("settings.reimport.review.noTag");
  }

  const groups: Group[] = [];
  for (const f of files) {
    const reason = why(f);
    const key = [folderOf(f.path), reason, f.candidates.map((c) => c.id).join()].join("\n");
    const group = groups.find((g) => g.key === key);
    if (group) group.files.push(f);
    else groups.push({ key, why: reason, files: [f] });
  }

  async function act(key: string, send: () => Promise<number>, species: string | null) {
    setBusy(key);
    try {
      const count = await send();
      if (species) toast.success(t("settings.reimport.review.imported", { count, species }));
      setChoosing(null);
      refreshReviewCount();
      await onChanged();
    } catch (err) {
      toast.error(
        errorMessage(
          err,
          t(species ? "settings.reimport.review.importFailed" : "settings.reimport.review.ignoreFailed"),
        ),
      );
    } finally {
      setBusy(null);
    }
  }

  const importAs = (
    key: string,
    some: SetAsideFile[],
    species: { id: string; scientificName: string; commonName: string | null },
  ) =>
    act(
      key,
      async () =>
        (await api.post("/library/set-aside/import", { ids: some.map((f) => f.id), speciesId: species.id })).imported,
      speciesName(species),
    );

  // iNaturalist's suggestion, as the import made it.
  const importSuggestion = (key: string, some: SetAsideFile[], s: Suggestion) =>
    act(
      key,
      async () =>
        (
          await api.post("/library/reimport/assign", {
            contentHashes: some.map((f) => f.contentHash),
            inatTaxonId: s.inatTaxonId,
            scientificName: s.scientificName,
          })
        ).assigned,
      speciesName(s),
    );

  const ignoreFiles = (key: string, some: SetAsideFile[]) =>
    act(
      key,
      async () => {
        for (const f of some) await api.post("/library/ignore", { contentHash: f.contentHash });
        return some.length;
      },
      null,
    );

  const picker = (key: string, some: SetAsideFile[]) => (
    <div className="w-64 max-w-full">
      <SpeciesPicker
        autoFocus
        placeholder={t("import.rows.typeSpecies")}
        onSelect={(s) =>
          void importAs(key, some, { id: s.id, scientificName: s.scientific_name, commonName: s.common_name })
        }
        onCancel={() => setChoosing(null)}
      />
    </div>
  );

  const thumbnail = (f: SetAsideFile, small = false) => (
    // raw-control: a thumbnail that opens the file full size.
    <button
      type="button"
      onClick={() => viewer.open(slides, files.indexOf(f))}
      aria-label={t("settings.reimport.review.openPreview", { file: fileNameOf(f.path) })}
      className="shrink-0 rounded-badge"
    >
      <img
        src={previewUrl(f)}
        alt=""
        loading="lazy"
        className={`${small ? "h-8 w-8" : "h-12 w-12"} rounded-badge bg-surface-muted object-cover`}
        onError={(e) => {
          (e.target as HTMLImageElement).style.visibility = "hidden";
        }}
      />
    </button>
  );

  return (
    <ul
      className="max-h-[36rem] divide-y divide-line overflow-y-auto"
      aria-label={t("settings.reimport.setAside.label")}
    >
      {groups.map(({ key, why: reason, files: members }) => {
        const first = members[0];
        const several = members.length > 1;
        const suggestion = first.status === "unrecognized" ? first.suggestion : null;
        return (
          <li key={key} className="space-y-2 py-3">
            <div className="flex items-center gap-3">
              {!several && thumbnail(first)}
              <div className="min-w-0 flex-1">
                {/* The name tells them apart: it comes first, the full path on hover. */}
                <FolderPath path={several ? folderOf(first.path) : first.path} className="text-footnote" />
                <p className="truncate text-caption text-muted" title={reason}>
                  {several ? t("settings.reimport.setAside.groupWhy", { count: members.length, why: reason }) : reason}
                </p>
              </div>
            </div>
            {choosing === key ? (
              picker(key, members)
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {first.status === "ambiguous" &&
                  first.candidates.slice(0, MAX_PICKS).map((c) => (
                    <Button
                      key={c.id}
                      size="sm"
                      variant="secondary"
                      onClick={() => void importAs(`${key}:${c.id}`, members, c)}
                      disabled={busy !== null}
                      loading={busy === `${key}:${c.id}`}
                      tooltip={{
                        label: t("settings.reimport.setAside.pickHint", {
                          count: members.length,
                          species: speciesName(c),
                        }),
                      }}
                      className="max-w-64"
                    >
                      <span className="truncate">{speciesName(c)}</span>
                    </Button>
                  ))}
                {suggestion && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void importSuggestion(`${key}:suggestion`, members, suggestion)}
                    disabled={busy !== null}
                    loading={busy === `${key}:suggestion`}
                  >
                    {t("settings.reimport.import.button")}
                  </Button>
                )}
                <Button size="sm" variant="link" onClick={() => setChoosing(key)} disabled={busy !== null}>
                  {t("settings.reimport.setAside.choose")}
                </Button>
                <Button
                  size="sm"
                  variant="link"
                  onClick={() => void ignoreFiles(`${key}:ignore`, members)}
                  disabled={busy !== null}
                  loading={busy === `${key}:ignore`}
                >
                  {several
                    ? t("settings.reimport.setAside.ignoreAll", { count: members.length })
                    : t("settings.reimport.review.ignore")}
                </Button>
              </div>
            )}
            {several && (
              <ul
                className="space-y-1"
                aria-label={t("settings.reimport.setAside.photosIn", { folder: fileNameOf(folderOf(first.path)) })}
              >
                {members.map((f) => (
                  <li key={f.id} className="flex items-center gap-3">
                    {thumbnail(f, true)}
                    <span className="min-w-0 flex-1 truncate text-footnote text-ink" title={f.path}>
                      {fileNameOf(f.path)}
                    </span>
                    {choosing === f.id ? (
                      picker(f.id, [f])
                    ) : (
                      <span className="flex shrink-0 items-center gap-2">
                        <Button size="sm" variant="link" onClick={() => setChoosing(f.id)} disabled={busy !== null}>
                          {t("settings.reimport.setAside.choose")}
                        </Button>
                        <Button
                          size="sm"
                          variant="link"
                          onClick={() => void ignoreFiles(`${f.id}:ignore`, [f])}
                          disabled={busy !== null}
                          loading={busy === `${f.id}:ignore`}
                        >
                          {t("settings.reimport.review.ignore")}
                        </Button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
      {viewer.node}
    </ul>
  );
}

/** The Settings > Library row: how many photos are set aside, and the list. `reloadKey` changes
 *  when an import ends, since it may have set more aside. */
export default function SetAsideRow({ reloadKey }: { reloadKey: unknown }) {
  const { t } = useTranslation();
  const location = useLocation();
  const [list, setList] = useState<SetAsideList | null>(null);
  const [open, setOpen] = useState(() => (location.state as Record<string, unknown> | null)?.[OPEN_SET_ASIDE] === true);
  const [loadingMore, setLoadingMore] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);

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
  // Opened from the Review page: brought into view.
  useEffect(() => {
    if (open && list) rowRef.current?.scrollIntoView({ block: "start" });
    // Only once the list first arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list === null]);

  async function more() {
    if (!list) return;
    setLoadingMore(true);
    try {
      const next = await api.get(apiPath("/library/set-aside", {}, { offset: list.files.length }));
      setList({ ...next, files: [...list.files, ...next.files] });
    } catch {
      // The button stays for another try.
    } finally {
      setLoadingMore(false);
    }
  }

  if (!list) return null;
  const leftOut = list.leftOut.notWildlife + list.leftOut.maybeWildlife;
  return (
    <>
      {list.total > 0 && (
        <div ref={rowRef}>
          <SettingRow
            label={t("settings.reimport.setAside.label")}
            description={t("settings.reimport.setAside.description", { count: list.total })}
            control={
              <Button variant="secondary" size="sm" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
                {open ? t("settings.reimport.unmatched.hide") : t("settings.reimport.unmatched.review")}
              </Button>
            }
          >
            {open && (
              <>
                <SetAsideList files={list.files} onChanged={load} />
                {list.files.length < list.total && (
                  <Button size="sm" variant="secondary" onClick={() => void more()} loading={loadingMore}>
                    {t("settings.reimport.setAside.more", { count: list.total - list.files.length })}
                  </Button>
                )}
              </>
            )}
          </SettingRow>
        </div>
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
  const [list, setList] = useState<SetAsideList | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const fetchPage = useCallback(
    (offset: number) => api.get(apiPath("/library/set-aside", {}, { kind, offset, q: query.trim() || undefined })),
    [kind, query],
  );
  const load = useCallback(
    () => fetchPage(0).then(setList).catch(ignore("Couldn't load the photos left out")),
    [fetchPage],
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
      const next = await fetchPage(list.files.length);
      setList({ ...next, files: [...list.files, ...next.files] });
    } catch {
      // The button stays for another try.
    } finally {
      setLoadingMore(false);
    }
  }

  async function importAnyway(key: string, body: { ids: string[] } | { kind: LeftOutKind }) {
    setBusy(key);
    try {
      const { queued, batchId } = await api.post("/library/set-aside/import-anyway", body);
      const undo = async (id: string) => {
        try {
          const { restored } = await api.post(
            apiPath("/library/set-aside/import-anyway/{batchId}/undo", { batchId: id }),
          );
          toast.success(t("settings.reimport.leftOut.undone", { count: restored }));
        } catch (err) {
          toast.error(errorMessage(err, t("settings.reimport.leftOut.undoFailed")));
        }
        refreshReviewCount();
        await Promise.all([load(), onChanged()]);
      };
      toast.show(t("settings.reimport.leftOut.queued", { count: queued }), {
        tone: "success",
        ...(batchId && { actions: [{ label: t("common.undo"), onClick: () => void undo(batchId) }] }),
      });
      refreshReviewCount();
      await Promise.all([load(), onChanged()]);
    } catch (err) {
      toast.error(errorMessage(err, t("settings.reimport.leftOut.failed")));
    } finally {
      setBusy(null);
    }
  }

  const files = list?.files ?? [];
  const filtered = query.trim() !== "";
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
