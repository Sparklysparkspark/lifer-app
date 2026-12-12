import { useTranslation } from "react-i18next";
import { useUploadQueue } from "../lib/uploadQueue";
import { useRateLimitWaiting } from "../lib/rateLimitWait";
import InlineSpinner from "./InlineSpinner";
import ProgressBar from "./ProgressBar";

// Rendered on every page (positioned by StatusTray), since uploads keep running in the background
// after the page that started them closes.
export default function UploadQueueBanner() {
  const { t } = useTranslation();
  const { jobs, targetsExternalDrive, justFinishedAt, finished } = useUploadQueue();
  // Also covers uploads the import screen sends itself, outside this queue.
  const waiting = useRateLimitWaiting();
  const inProgress = jobs.filter((j) => !j.done).length;
  const failed = jobs.filter((j) => j.done && j.error).length;
  const skipped = jobs.filter((j) => j.skipped).length;
  // The queue clears justFinishedAt itself after a few seconds (lib/uploadQueue.ts).
  const justFinished = jobs.length === 0 && justFinishedAt != null;
  // Bytes across the files whose uploads report a size; a finished file counts as fully sent.
  const sized = jobs.filter((j) => j.totalBytes);
  const totalBytes = sized.reduce((sum, j) => sum + j.totalBytes!, 0);
  const sentBytes = sized.reduce((sum, j) => sum + (j.done ? j.totalBytes! : (j.sentBytes ?? 0)), 0);
  const uploadFraction = totalBytes > 0 && sentBytes < totalBytes ? sentBytes / totalBytes : null;

  return (
    <>
      {waiting && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-footnote text-muted shadow-sm"
        >
          <InlineSpinner tone="ink" />
          <span>{t("upload.banner.waiting")}</span>
        </div>
      )}
      {(jobs.length > 0 || justFinished) && (
        <div className="flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-footnote text-muted shadow-sm">
          {jobs.length > 0 ? (
            <>
              <InlineSpinner tone="ink" />
              <span>
                {t("upload.banner.uploading", { done: jobs.length - inProgress, total: jobs.length, failed, skipped })}
              </span>
              {uploadFraction != null && (
                <ProgressBar
                  value={uploadFraction}
                  size="xs"
                  tone="ink"
                  label={t("upload.banner.progressLabel")}
                  className="w-20"
                />
              )}
              {targetsExternalDrive && (
                <span className="font-medium text-amber-700 dark:text-amber-400">{t("upload.banner.keepDrive")}</span>
              )}
            </>
          ) : (
            <span>
              {finished && finished.species > 0
                ? t("upload.banner.filed", { ...finished, count: finished.imported })
                : t("upload.banner.finished")}
            </span>
          )}
        </div>
      )}
    </>
  );
}
