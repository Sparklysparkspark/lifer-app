// Identical copies, photo by photo: every file that's the same picture, each ticked to go to Trash
// or unticked to keep, the plainest name kept unless the user picks another. Nothing moves until
// the user confirms, and each photo keeps at least one file. Opening a thumbnail compares them
// full size.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "../../components/Button";
import Checkbox from "../../components/Checkbox";
import FormMessage from "../../components/FormMessage";
import Lightbox from "../../components/Lightbox";
import Modal from "../../components/Modal";
import { formatBytes } from "../../lib/format";

export interface CopyFile {
  captureId: string;
  photoId: string | null;
  fileName: string;
  bytes: number;
  removable: boolean;
  isGroup: boolean;
}
export interface CopyGroup {
  keep: string;
  files: CopyFile[];
}
/** What to do: files to make their photo's main file first (the old main file is going), then
 *  the files to move to Trash. */
export interface CopiesPlan {
  promote: string[];
  trash: string[];
}

const thumb = (f: CopyFile) => (f.photoId ? `/api/photos/${f.photoId}/thumb` : null);
const display = (f: CopyFile) => (f.photoId ? `/api/photos/${f.photoId}/display` : "");

/** The plan for the files ticked: a photo's main file going hands its versions to a file kept. */
export function copiesPlan(groups: CopyGroup[], ticked: ReadonlySet<string>): CopiesPlan {
  const plan: CopiesPlan = { promote: [], trash: [] };
  for (const g of groups) {
    const going = g.files.filter((f) => f.removable && ticked.has(f.captureId));
    if (going.length === 0) continue;
    if (going.some((f) => f.isGroup)) {
      const kept =
        g.files.find((f) => !ticked.has(f.captureId) && f.captureId === g.keep) ??
        g.files.find((f) => !ticked.has(f.captureId));
      if (kept) plan.promote.push(kept.captureId);
    }
    plan.trash.push(...going.map((f) => f.captureId));
  }
  return plan;
}

export default function IdenticalCopiesReview({
  groups,
  busy,
  onClose,
  onConfirm,
}: {
  groups: CopyGroup[];
  busy: boolean;
  onClose: () => void;
  onConfirm: (plan: CopiesPlan) => void;
}) {
  const { t } = useTranslation();
  const initial = useMemo(
    () =>
      new Set(
        groups.flatMap((g) => g.files.filter((f) => f.removable && f.captureId !== g.keep).map((f) => f.captureId)),
      ),
    [groups],
  );
  const [ticked, setTicked] = useState<Set<string>>(initial);
  const [viewing, setViewing] = useState<{ group: CopyGroup; index: number } | null>(null);
  const keepsNone = (g: CopyGroup) => g.files.every((f) => ticked.has(f.captureId));
  const blocked = groups.some(keepsNone);
  const plan = copiesPlan(groups, ticked);
  const bytes = groups.flatMap((g) => g.files).reduce((n, f) => n + (ticked.has(f.captureId) ? f.bytes : 0), 0);
  const toggle = (id: string, on: boolean) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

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
            {blocked
              ? t("settings.versions.copies.review.keepOne")
              : t("settings.versions.copies.review.selected", { count: plan.trash.length, size: formatBytes(bytes) })}
          </span>
        }
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={plan.trash.length === 0 || blocked}
              loading={busy}
              onClick={() => onConfirm(plan)}
            >
              {t("settings.versions.copies.review.confirm", { count: plan.trash.length })}
            </Button>
          </>
        }
      >
        <ul className="flex max-h-[60vh] flex-col divide-y divide-line overflow-y-auto">
          {groups.map((g) => (
            <li key={g.keep} className="py-3">
              <div className="flex flex-wrap items-start gap-4">
                {g.files.map((f, i) => {
                  const kept = !ticked.has(f.captureId);
                  return (
                    <div key={f.captureId} className="flex w-28 min-w-0 flex-col gap-1">
                      {/* raw-control: a photo thumbnail that opens it full size, as the Versions panel's. */}
                      <button
                        type="button"
                        onClick={() => setViewing({ group: g, index: i })}
                        aria-label={t("settings.versions.copies.review.view", { name: f.fileName })}
                        className={`block h-28 w-28 overflow-hidden rounded-control bg-surface-muted focus-visible:outline-2 focus-visible:outline-accent ${kept ? "ring-2 ring-accent" : "opacity-60"}`}
                      >
                        {thumb(f) && (
                          <img src={thumb(f)!} alt="" loading="lazy" className="h-full w-full object-cover" />
                        )}
                      </button>
                      <span className="truncate text-caption text-ink" title={f.fileName}>
                        {f.fileName}
                      </span>
                      {f.removable ? (
                        <Checkbox
                          size="sm"
                          checked={!kept}
                          onChange={(on) => toggle(f.captureId, on)}
                          aria-label={t("settings.versions.copies.review.trashOne", { name: f.fileName })}
                          labelClassName="text-caption"
                        >
                          {kept
                            ? t("settings.versions.copies.review.keep")
                            : t("settings.versions.copies.review.trash")}
                        </Checkbox>
                      ) : (
                        <span className="text-caption text-muted">{t("settings.versions.copies.review.stays")}</span>
                      )}
                    </div>
                  );
                })}
              </div>
              {keepsNone(g) && (
                <FormMessage className="mt-2" error={t("settings.versions.copies.review.keepOneHere")} />
              )}
            </li>
          ))}
        </ul>
      </Modal>
      {viewing && (
        <Lightbox
          slides={viewing.group.files.map((f) => ({
            url: display(f),
            thumbUrl: thumb(f),
            caption: ticked.has(f.captureId)
              ? f.fileName
              : t("settings.versions.copies.review.keepCaption", { name: f.fileName }),
          }))}
          index={viewing.index}
          onIndexChange={(index) => setViewing({ ...viewing, index })}
          onClose={() => setViewing(null)}
        />
      )}
    </>
  );
}
