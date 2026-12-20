import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { api, type ApiResponse } from "../api/client";
import { useDropdownMenu } from "../hooks/useDropdownMenu";
import { useJobPoll } from "../hooks/useJobPoll";
import { useStorageVolumes } from "../hooks/useStorageVolumes";
import { useToast } from "../hooks/useToast";
import { errorMessage } from "../lib/errorMessage";
import { formatNumber } from "../lib/format";
import Button from "./Button";
import JobProgress from "./JobProgress";
import Menu, { MenuItem, MenuPanel } from "./Menu";

type QueueStatus = ApiResponse<"/filing/queue">;
type Waiting = QueueStatus["waiting"][number];

const STATUS_URL = "/filing/queue";

const kindKey = (w: Waiting) => (w.kinds.length === 1 ? w.kinds[0] : "mixed");
const WAITING = {
  raw: "filing.queue.waiting.raw",
  cameraJpeg: "filing.queue.waiting.cameraJpeg",
  edit: "filing.queue.waiting.edit",
  video: "filing.queue.waiting.video",
  audio: "filing.queue.waiting.audio",
  mixed: "filing.queue.waiting.mixed",
} as const;
const KIND_WORDS = {
  raw: "filing.queue.kindWords.raw",
  cameraJpeg: "filing.queue.kindWords.cameraJpeg",
  edit: "filing.queue.kindWords.edit",
  video: "filing.queue.kindWords.video",
  audio: "filing.queue.kindWords.audio",
  mixed: "filing.queue.kindWords.mixed",
} as const;

function waitingLine(w: Waiting, t: TFunction): string[] {
  const lines: string[] = [];
  if (w.moves > 0) lines.push(t(WAITING[kindKey(w)], { count: w.moves, drive: w.label }));
  if (w.copies > 0) lines.push(t("filing.queue.copies", { count: w.copies, drive: w.label }));
  return lines;
}

/** Files waiting for a drive that isn't connected (or a copy owed to one), and their move once it
 *  is, on every page (positioned by StatusTray). During an import, it asks for the drive and
 *  offers another one instead; nothing waits on the answer. */
export default function FilingQueueTray() {
  const { t } = useTranslation();
  const toast = useToast();
  const job = useJobPoll<QueueStatus>(STATUS_URL, {
    idleIntervalMs: 10_000,
    onFinish: (s) => {
      if (s.moved > 0 && s.label) toast.success(t("filing.queue.moved", { count: s.moved, drive: s.label }));
    },
  });
  const status = job.status;
  const waiting = (status?.waiting ?? []).filter((w) => !w.connected && w.moves + w.copies > 0);
  const failing = (status?.waiting ?? []).filter((w) => w.connected && w.failed > 0);
  const saving = status?.saving ?? 0;
  const savingError = status?.savingError?.replace(/\.$/, "");
  if (!status || (!status.running && saving === 0 && waiting.length === 0 && failing.length === 0)) return null;

  return (
    <div
      role="status"
      aria-label={t("filing.queue.trayLabel")}
      className="w-96 max-w-full space-y-2 rounded-panel border border-line bg-surface p-3 text-footnote shadow-sm"
    >
      {saving > 0 ? (
        <p className="text-ink">
          {status.savingWaits
            ? t("filing.queue.savingWaits", { formatted: formatNumber(saving) })
            : savingError
              ? t("filing.queue.savingFailed", { formatted: formatNumber(saving), reason: savingError })
              : t("filing.queue.saving", { formatted: formatNumber(saving) })}
        </p>
      ) : (
        status.running && (
          <JobProgress
            compact
            status={status}
            phases={{ moving: { label: t("filing.queue.moving", { drive: status.label ?? "" }), progress: "count" } }}
          />
        )
      )}
      {waiting.map((w) => (
        <WaitingDrive key={w.volumeId ?? w.folder} waiting={w} onChanged={() => void job.refresh()} />
      ))}
      {failing.map((w) => (
        <p key={w.volumeId ?? w.folder} className="text-muted">
          {t("filing.queue.failed", {
            count: w.failed,
            reason: errorMessage(w.lastError, t("filing.queue.failedFallback")),
          })}
        </p>
      ))}
    </div>
  );
}

function WaitingDrive({ waiting: w, onChanged }: { waiting: Waiting; onChanged: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const { volumes } = useStorageVolumes();
  const { openKey, setOpenKey, ref } = useDropdownMenu<true>();
  const [switching, setSwitching] = useState(false);
  const thisImport = w.moves > 0 && w.recent;
  // Another connected drive can take this import's files; a folder rule has no stand-in.
  const others = w.volumeId ? volumes.filter((v) => v.connected && v.id !== w.volumeId) : [];

  async function switchTo(to: string) {
    setOpenKey(null);
    setSwitching(true);
    try {
      await api.post("/filing/queue/redirect", { from: w.volumeId!, to });
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err, t("filing.queue.redirectFailed")));
    } finally {
      setSwitching(false);
    }
  }

  if (!thisImport) return <p className="text-ink">{waitingLine(w, t).join(". ")}.</p>;
  return (
    <div className="space-y-2">
      <p className="text-callout font-medium break-words text-ink">
        {t("filing.queue.connect", { drive: w.label, kind: t(KIND_WORDS[kindKey(w)]) })}
      </p>
      <p className="text-muted">
        {waitingLine(w, t).join(". ")}. {t("filing.queue.connectHint")}
      </p>
      {others.length > 0 && (
        <Menu
          open={openKey === true}
          onToggle={() => setOpenKey(openKey ? null : true)}
          menuRef={ref}
          className="relative"
          trigger={(props) => (
            <Button {...props} variant="secondary" size="sm" loading={switching}>
              {t("filing.queue.useAnother")}
            </Button>
          )}
        >
          <MenuPanel className="w-64">
            {others.map((v) => (
              <MenuItem key={v.id} onSelect={() => void switchTo(v.id)}>
                {v.label}
              </MenuItem>
            ))}
          </MenuPanel>
        </Menu>
      )}
    </div>
  );
}
