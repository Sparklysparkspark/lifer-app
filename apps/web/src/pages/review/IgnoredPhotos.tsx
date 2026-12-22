// Photos and folders ignored in Review stay out of every import. This lists them, the photos
// filterable by folder or name, and Stop ignoring puts them back in Review.
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, apiPath, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import Modal from "../../components/Modal";
import SearchInput from "../../components/SearchInput";
import FolderPath from "../../components/FolderPath";
import { useLightbox } from "../../components/Lightbox";
import { useToast } from "../../hooks/useToast";
import { useLatest } from "../../hooks/useLatest";
import { errorMessage } from "../../lib/errorMessage";
import { formatNumber } from "../../lib/format";
import { ignore } from "../../lib/ignore";
import { fileNameOf, folderOf } from "./setAside";

type SetAsideList = ApiResponse<"/library/set-aside">;
// Busy key of Stop ignoring all.
const ALL = "all";

export default function IgnoredPhotos({ count, onChanged }: { count: number; onChanged: () => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="link" size="sm" onClick={() => setOpen(true)}>
        {count > 0 ? t("review.ignored.open", { formatted: formatNumber(count) }) : t("review.ignored.openFolders")}
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        size="lg"
        title={t("review.ignored.title")}
        description={t("review.ignored.description")}
        footer={<Button onClick={() => setOpen(false)}>{t("common.done")}</Button>}
      >
        {open && <IgnoredLists onChanged={onChanged} />}
      </Modal>
    </>
  );
}

function IgnoredLists({ onChanged }: { onChanged: () => void }) {
  const [folders, setFolders] = useState(0);
  return (
    <div className="space-y-section">
      <IgnoredFolders onChanged={onChanged} onCount={setFolders} />
      <IgnoredList onChanged={onChanged} hideEmpty={folders > 0} />
    </div>
  );
}

type IgnoredFolder = ApiResponse<"/library/set-aside/folders">["ignored"][number];

/** Folders ignored whole, subfolders and later photos included; nothing shows when there are none. */
function IgnoredFolders({ onChanged, onCount }: { onChanged: () => void; onCount: (n: number) => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [folders, setFolders] = useState<IgnoredFolder[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(
    () =>
      api
        .get("/library/set-aside/folders")
        .then((r) => {
          setFolders(r.ignored);
          onCount(r.ignored.length);
        })
        .catch(ignore("Couldn't load the ignored folders")),
    [onCount],
  );
  useEffect(() => void load(), [load]);

  async function stop(path: string) {
    setBusy(path);
    try {
      await api.post("/library/set-aside/folders/unignore", { paths: [path] });
      await load();
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err, t("review.ignored.failed")));
    } finally {
      setBusy(null);
    }
  }

  if (folders.length === 0) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-headline font-semibold text-ink">{t("review.ignored.folders")}</h3>
      <ul className="max-h-64 divide-y divide-line overflow-y-auto rounded-control border border-line">
        {folders.map((f) => (
          <li key={f.path} className="flex items-center gap-3 px-3 py-2">
            <div className="min-w-0 flex-1">
              <FolderPath path={f.path} className="text-callout" />
              <p className="text-footnote text-muted">{t("review.ignored.folderCount", { count: f.count })}</p>
            </div>
            <Button
              size="sm"
              variant="link"
              disabled={busy !== null}
              loading={busy === f.path}
              onClick={() => void stop(f.path)}
            >
              {t("review.ignored.stop")}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** hideEmpty: with folders listed above, no ignored photos needs no filter or "none" line. */
function IgnoredList({ onChanged, hideEmpty }: { onChanged: () => void; hideEmpty: boolean }) {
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

  const fetchPage = useCallback(
    (forQ: string, offset: number) =>
      api.get(apiPath("/library/set-aside", {}, { kind: "ignored", offset, q: forQ || undefined })),
    [],
  );
  const load = useCallback(
    () =>
      fetchPage(q, 0)
        .then((res) => {
          if (currentQ.current === q) setList({ ...res, q });
        })
        .catch(ignore("Couldn't load the ignored photos")),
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

  async function stop(key: string, body: { ids: string[] } | { all: true; q?: string }) {
    setBusy(key);
    try {
      await api.post("/library/set-aside/unignore", body);
      await load();
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err, t("review.ignored.failed")));
    } finally {
      setBusy(null);
    }
  }

  const files = list?.files ?? [];
  if (hideEmpty && list?.total === 0 && !list.q) return null;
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
        {list && list.total > 1 && (
          <Button
            size="sm"
            variant="secondary"
            disabled={busy !== null}
            loading={busy === ALL}
            onClick={() => void stop(ALL, list.q ? { all: true, q: list.q } : { all: true })}
          >
            {t("review.ignored.stopAll", { formatted: formatNumber(list.total) })}
          </Button>
        )}
      </div>
      {list && list.total === 0 && <p className="text-footnote text-muted">{t("settings.reimport.leftOut.none")}</p>}
      <ul
        className="grid max-h-[36rem] grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-3 overflow-y-auto"
        aria-label={t("review.ignored.title")}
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
            <p className="truncate text-caption text-muted" title={f.path}>
              {fileNameOf(folderOf(f.path))}
            </p>
            <Button
              size="sm"
              variant="link"
              disabled={busy !== null}
              loading={busy === f.id}
              onClick={() => void stop(f.id, { ids: [f.id] })}
            >
              {t("review.ignored.stop")}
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
