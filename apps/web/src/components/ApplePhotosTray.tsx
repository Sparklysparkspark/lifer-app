import { useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { ApiResponse } from "../api/client";
import { useApplePhotosAvailable } from "../hooks/useApplePhotosAvailable";
import { useJobPoll } from "../hooks/useJobPoll";
import { useToast } from "../hooks/useToast";
import JobProgress from "./JobProgress";

export type ApplePhotosStatus = ApiResponse<"/apple-photos/send/status">;
export const APPLE_PHOTOS_STATUS_URL = "/apple-photos/send/status";
export const APPLE_PHOTOS_CANCEL_URL = "/apple-photos/send/cancel";

// Whether the send dialog is up: it shows the job itself then, so the tray and toast stay out.
let dialogOpen = false;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
/** Called by ApplePhotosDialog while it's open. */
export function setApplePhotosDialogOpen(open: boolean): void {
  dialogOpen = open;
  listeners.forEach((l) => l());
}

/** What a finished send did, in one line. */
export function applePhotosSummary(s: ApplePhotosStatus, t: TFunction): string {
  return [
    t("applePhotos.done", { count: s.added }),
    s.unchanged > 0 ? t("applePhotos.unchanged", { count: s.unchanged }) : "",
    s.notFound > 0 ? t("applePhotos.notFound", { count: s.notFound }) : "",
    s.failed > 0 ? t("applePhotos.failed", { count: s.failed }) : "",
  ]
    .filter(Boolean)
    .map((part) => (/[.!?]$/.test(part) ? part : `${part}.`))
    .join(" ");
}

// A send to Apple Photos keeps going after its dialog closes: its progress shows here (positioned
// by StatusTray) and a toast sums it up when it ends.
export default function ApplePhotosTray() {
  const { t } = useTranslation();
  const toast = useToast();
  const available = useApplePhotosAvailable();
  const open = useSyncExternalStore(subscribe, () => dialogOpen);
  const job = useJobPoll<ApplePhotosStatus>(available ? APPLE_PHOTOS_STATUS_URL : null, {
    onFinish: (s) => {
      if (dialogOpen || s.mode !== "send" || s.cancelled) return;
      if (s.problem === "automation_denied") toast.show(t("applePhotos.denied"), { tone: "error", durationMs: null });
      else if (s.problem === "photos_unavailable") toast.error(t("applePhotos.unavailable"));
      else if (s.error) toast.error(t("applePhotos.error"));
      else if (s.failed > 0 || s.notFound > 0) toast.show(applePhotosSummary(s, t), { tone: "info", durationMs: null });
      else toast.success(applePhotosSummary(s, t));
    },
  });
  const { refresh } = job;
  // The dialog started the job on its own poll, so the tray picks it up when the dialog closes.
  useEffect(() => {
    if (available && !open) void refresh();
  }, [available, open, refresh]);

  const s = job.status;
  if (open || !s?.running || s.mode !== "send") return null;
  return (
    <div
      role="status"
      aria-label={t("applePhotos.title")}
      className="w-96 max-w-full rounded-panel border border-line bg-surface p-3 shadow-sm"
    >
      <JobProgress
        compact
        status={s}
        phases={{ finding: t("applePhotos.checking"), sending: t("applePhotos.sending") }}
        onCancel={() => void job.cancel(APPLE_PHOTOS_CANCEL_URL)}
        cancelling={job.cancelling}
      />
    </div>
  );
}
