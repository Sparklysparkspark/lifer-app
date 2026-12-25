import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { JobStatus } from "@lifer/shared";
import Button from "../../components/Button";
import FormMessage from "../../components/FormMessage";
import JobProgress from "../../components/JobProgress";
import { useConfirm } from "../../hooks/useConfirm";
import { useJobPoll } from "../../hooks/useJobPoll";
import { SettingRow } from "./shared";

type ReorganizeStatus = JobStatus<{ moved: number; skipped: number; failed: number; waiting?: number; total: number }>;
type Move = { kind: keyof typeof COUNTS; to: string | null; count: number; waiting: boolean };
const BASE = "/settings/reorganize-originals";
const PREVIEW = `${BASE}/preview`;
// A finished check is reused for this long when the person comes back to it, unless a run came after.
const PREVIEW_FRESH_MS = 15 * 60_000;
const COUNTS = {
  raw: "filing.counts.raw",
  cameraJpeg: "filing.counts.cameraJpeg",
  edit: "filing.counts.edit",
  video: "filing.counts.video",
  audio: "filing.counts.audio",
} as const;

/** A finished check's moves while still fresh: recent, and no run since. */
function freshMoves(p: JobStatus<{ moves: Move[] }> | null, runFinishedAt: number | null): Move[] | null {
  if (!p?.result || !p.finishedAt || p.finishedAt <= (runFinishedAt ?? 0)) return null;
  return Date.now() - p.finishedAt < PREVIEW_FRESH_MS ? p.result.moves : null;
}

/** "Reorganize existing photos": one background job shared by Library and Species and import, so
 *  leaving the page keeps it running and coming back shows its progress. */
export default function ReorganizeRow({
  description,
  confirmMessage,
}: {
  description: string;
  confirmMessage: string;
}) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const [result, setResult] = useState<string | null>(null);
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
  // What a run would move, so a big one isn't a surprise. On a big library the check takes as long
  // as a run, so it's a background job too; a failed check still asks, without the list.
  const preview = useJobPoll<JobStatus<{ moves: Move[] }>>(`${PREVIEW}/status`, {
    onFinish: (s) => !s.cancelled && void ask(s.result?.moves ?? []),
  });
  const running = !!job.status?.running;
  const checking = !!preview.status?.running;

  async function start() {
    const moves = freshMoves(preview.status, job.status?.finishedAt ?? null);
    if (moves) return ask(moves);
    await preview.start(PREVIEW);
  }

  async function ask(moves: Move[]) {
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
    await job.start(`${BASE}?background=1`);
  }

  return (
    <SettingRow
      label={t("settings.library.reorganizeLabel")}
      description={description}
      control={
        !running &&
        !checking && (
          <Button variant="secondary" size="sm" onClick={() => void start()} loading={job.starting || preview.starting}>
            {t("settings.library.reorganize")}
          </Button>
        )
      }
    >
      <JobProgress
        status={preview.status}
        fallbackLabel={t("settings.library.reorganizeChecking")}
        onCancel={() => void preview.cancel(`${PREVIEW}/cancel`)}
        cancelling={preview.cancelling}
        error={preview.actionError}
      />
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
