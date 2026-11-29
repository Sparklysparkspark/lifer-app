// Identical copies, photo by photo: the file kept beside the copies of it, each ticked to go.
// Nothing moves until the user confirms; opening a thumbnail compares them full size.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "../../components/Button";
import Checkbox from "../../components/Checkbox";
import Lightbox from "../../components/Lightbox";
import Modal from "../../components/Modal";
import { formatBytes } from "../../lib/format";

export interface CopyFile {
  captureId: string;
  photoId: string | null;
  fileName: string;
  bytes: number;
}
export interface CopyGroup {
  keep: CopyFile;
  copies: CopyFile[];
}

const thumb = (f: CopyFile) => (f.photoId ? `/api/photos/${f.photoId}/thumb` : null);
const display = (f: CopyFile) => (f.photoId ? `/api/photos/${f.photoId}/display` : "");

export default function IdenticalCopiesReview({
  groups,
  busy,
  onClose,
  onConfirm,
}: {
  groups: CopyGroup[];
  busy: boolean;
  onClose: () => void;
  onConfirm: (captureIds: string[]) => void;
}) {
  const { t } = useTranslation();
  const all = useMemo(() => groups.flatMap((g) => g.copies.map((c) => c.captureId)), [groups]);
  const [picked, setPicked] = useState(() => new Set(all));
  const [viewing, setViewing] = useState<{ group: CopyGroup; index: number } | null>(null);
  const bytes = groups.flatMap((g) => g.copies).reduce((n, c) => n + (picked.has(c.captureId) ? c.bytes : 0), 0);
  const toggle = (id: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const tile = (group: CopyGroup, f: CopyFile, index: number, label: string) => (
    <button
      type="button"
      onClick={() => setViewing({ group, index })}
      aria-label={t("settings.versions.copies.review.view", { name: f.fileName })}
      className="block h-24 w-24 shrink-0 overflow-hidden rounded-control bg-surface-muted focus-visible:outline-2 focus-visible:outline-accent"
      title={label}
    >
      {thumb(f) && <img src={thumb(f)!} alt="" loading="lazy" className="h-full w-full object-cover" />}
    </button>
  );

  return (
    <>
      <Modal
        open
        size="lg"
        onClose={onClose}
        title={t("settings.versions.copies.review.title")}
        description={t("settings.versions.copies.review.description")}
        footerStart={
          <span className="text-footnote text-muted">
            {t("settings.versions.copies.review.selected", { count: picked.size, size: formatBytes(bytes) })}
          </span>
        }
        footer={
          <>
            <Button variant="secondary" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              disabled={picked.size === 0}
              loading={busy}
              onClick={() => onConfirm(all.filter((id) => picked.has(id)))}
            >
              {t("settings.versions.copies.review.confirm", { count: picked.size })}
            </Button>
          </>
        }
      >
        <ul className="flex max-h-[60vh] flex-col divide-y divide-line overflow-y-auto">
          {groups.map((g) => (
            <li key={g.keep.captureId} className="flex flex-wrap items-start gap-4 py-3">
              <div className="flex min-w-0 flex-col gap-1">
                {tile(g, g.keep, 0, g.keep.fileName)}
                <span className="max-w-24 truncate text-caption text-muted" title={g.keep.fileName}>
                  {t("settings.versions.copies.review.keep")}
                </span>
              </div>
              {g.copies.map((c, i) => (
                <div key={c.captureId} className="flex min-w-0 flex-col gap-1">
                  {tile(g, c, i + 1, c.fileName)}
                  <Checkbox
                    size="sm"
                    checked={picked.has(c.captureId)}
                    onChange={(on) => toggle(c.captureId, on)}
                    labelClassName="max-w-24 truncate text-caption"
                    title={c.fileName}
                  >
                    {c.fileName}
                  </Checkbox>
                </div>
              ))}
            </li>
          ))}
        </ul>
      </Modal>
      {viewing && (
        <Lightbox
          slides={[viewing.group.keep, ...viewing.group.copies].map((f, i) => ({
            url: display(f),
            thumbUrl: thumb(f),
            caption:
              i === 0 ? t("settings.versions.copies.review.keepCaption", { name: f.fileName }) : f.fileName,
          }))}
          index={viewing.index}
          onIndexChange={(index) => setViewing({ ...viewing, index })}
          onClose={() => setViewing(null)}
        />
      )}
    </>
  );
}
