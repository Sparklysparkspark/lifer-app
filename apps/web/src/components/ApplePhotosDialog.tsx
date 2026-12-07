import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import Button from "./Button";
import FormMessage from "./FormMessage";
import JobProgress from "./JobProgress";
import Modal from "./Modal";
import {
  APPLE_PHOTOS_CANCEL_URL,
  APPLE_PHOTOS_STATUS_URL,
  setApplePhotosDialogOpen,
  type ApplePhotosStatus,
} from "./ApplePhotosTray";
import { useJobPoll } from "../hooks/useJobPoll";

const START = "/apple-photos/send";

/** Send keywords to Apple Photos: first finds the photos in Photos and says how many it found,
 *  then sets keywords only when the user confirms. Closing stops a check; a send keeps going in
 *  the status tray. */
export default function ApplePhotosDialog({
  captureIds,
  albumId,
  onClose,
}: {
  captureIds?: string[];
  albumId?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const job = useJobPoll<ApplePhotosStatus>(APPLE_PHOTOS_STATUS_URL);
  const started = useRef(false);
  const selection = albumId ? { albumId } : { captureIds };
  const check = () => void job.start(START, { mode: "check", ...selection });

  useEffect(() => {
    setApplePhotosDialogOpen(true);
    return () => setApplePhotosDialogOpen(false);
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    check();
    // Runs once on open; the selection doesn't change while the dialog is up.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const s = job.status;
  const ready = s && !s.running && !job.starting && s.finishedAt != null;
  const problem =
    s?.problem === "automation_denied"
      ? t("applePhotos.denied")
      : s?.problem === "photos_unavailable"
        ? t("applePhotos.unavailable")
        : s?.error
          ? t("applePhotos.error")
          : (job.actionError ?? null);
  const checked = ready && !problem && s.mode === "check";
  const sent = ready && !problem && s.mode === "send";
  const sending = !!s?.running && s.mode === "send";
  const close = () => {
    // Only a send is worth finishing unseen; a check is just a look.
    if (s?.running && s.mode === "check") void job.cancel(APPLE_PHOTOS_CANCEL_URL);
    onClose();
  };

  return (
    <Modal
      open
      onClose={close}
      size="sm"
      title={t("applePhotos.title")}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            {t(sent ? "common.done" : sending ? "common.close" : "common.cancel")}
          </Button>
          {problem && <Button onClick={check}>{t("applePhotos.tryAgain")}</Button>}
          {checked && (
            <Button disabled={s.found === 0} onClick={() => void job.start(START, { mode: "send", ...selection })}>
              {t("applePhotos.send")}
            </Button>
          )}
        </>
      }
    >
      {s?.running || job.starting || !s ? (
        <JobProgress
          compact
          status={s?.running ? s : null}
          phases={{ finding: t("applePhotos.checking"), sending: t("applePhotos.sending") }}
          fallbackLabel={t("applePhotos.checking")}
          // A check stops with the footer's Cancel; a send needs its own, since closing leaves it running.
          onCancel={sending ? () => job.cancel(APPLE_PHOTOS_CANCEL_URL) : undefined}
          cancelling={job.cancelling}
        />
      ) : problem ? (
        <FormMessage error={problem} />
      ) : (
        <div className="space-y-2 text-callout">
          {checked && s.found === 0 ? (
            <p>{t("applePhotos.noneFound")}</p>
          ) : (
            <>
              <p className="text-ink">
                {sent ? t("applePhotos.done", { count: s.added }) : t("applePhotos.found", { count: s.found })}
              </p>
              {checked && <p className="text-muted">{t("applePhotos.explain")}</p>}
              {sent && s.unchanged > 0 && (
                <p className="text-muted">{t("applePhotos.unchanged", { count: s.unchanged })}</p>
              )}
              {s.notFound > 0 && <p className="text-muted">{t("applePhotos.notFound", { count: s.notFound })}</p>}
              {sent && s.failed > 0 && <FormMessage error={t("applePhotos.failed", { count: s.failed })} />}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
