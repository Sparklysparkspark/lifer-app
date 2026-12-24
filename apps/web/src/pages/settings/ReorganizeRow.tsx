import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { JobStatus, Mode } from "@lifer/shared";
import Button from "../../components/Button";
import FormMessage from "../../components/FormMessage";
import JobProgress from "../../components/JobProgress";
import { useConfirm } from "../../hooks/useConfirm";
import { useJobPoll } from "../../hooks/useJobPoll";
import { api, apiPath } from "../../api/client";
import { SettingRow } from "./shared";

type ReorganizeStatus = JobStatus<{ moved: number; skipped: number; failed: number; waiting?: number; total: number }>;
const BASE = "/settings/reorganize-originals";
const COUNTS = {
  raw: "filing.counts.raw",
  cameraJpeg: "filing.counts.cameraJpeg",
  edit: "filing.counts.edit",
  video: "filing.counts.video",
  audio: "filing.counts.audio",
} as const;

/** "Reorganize existing photos": one background job shared by Library and Species and import, so
 *  leaving the page keeps it running and coming back shows its progress. */
export default function ReorganizeRow({
  description,
  confirmMessage,
  mode,
}: {
  description: string;
  confirmMessage: string;
  /** Only this mode's files; every file if left out. */
  mode?: Mode;
}) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const [result, setResult] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const job = useJobPoll<ReorganizeStatus>(`${BASE}/status`, {
    onFinish: (s) =>
      s.result &&
      !s.error &&
      !s.cancelled &&
      setResult(
        [
          t("settings.library.reorganizeResult", s.result),
          s.result.waiting ? t("settings.library.reorganizeWaiting", { count: s.result.waiting }) : "",
        ]
          .filter(Boolean)
          .join(" "),
      ),
  });
  const running = !!job.status?.running;

  async function start() {
    // The moves between drives, so a big one isn't a surprise; without them it still asks.
    setChecking(true);
    const moves = await api
      .get(apiPath("/settings/reorganize-originals/preview", {}, { mode }))
      .then((r) => r.moves ?? [])
      .catch(() => []);
    setChecking(false);
    const ok = await confirm({
      title: t("settings.library.reorganizeConfirm.title"),
      message: (
        <>
          <p>{confirmMessage}</p>
          {moves.length > 0 && (
            <ul className="mt-2 max-h-48 list-disc space-y-0.5 overflow-y-auto pl-5">
              {moves.map((m) => (
                <li key={`${m.kind}:${m.to}:${m.waiting}`}>
                  {t(
                    m.waiting ? "settings.library.reorganizePreview.wait" : "settings.library.reorganizePreview.move",
                    {
                      files: t(COUNTS[m.kind], { count: m.count }),
                      to: m.to ?? t("filing.where.library"),
                    },
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      ),
      confirmLabel: t("settings.library.reorganize"),
    });
    if (!ok) return;
    setResult(null);
    await job.start(`${BASE}?background=1${mode ? `&mode=${mode}` : ""}`);
  }

  return (
    <SettingRow
      label={t("settings.library.reorganizeLabel")}
      description={description}
      control={
        !running && (
          <Button variant="secondary" size="sm" onClick={() => void start()} loading={job.starting || checking}>
            {t("settings.library.reorganize")}
          </Button>
        )
      }
    >
      <JobProgress
        status={job.status}
        fallbackLabel={t("settings.library.reorganizing")}
        onCancel={() => void job.cancel(`${BASE}/cancel`)}
        cancelling={job.cancelling}
        error={job.status?.error ? t("settings.library.reorganizeFailed") : job.actionError}
      />
      {result && <FormMessage success={result} />}
    </SettingRow>
  );
}
