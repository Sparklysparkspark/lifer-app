import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import { useDeploymentMode } from "../hooks/useDeploymentMode";
import { useJobPoll } from "../hooks/useJobPoll";
import { useModes } from "../hooks/useModes";
import { publishVisible } from "../lib/appBuild";
import type { Destination, PublishStatus } from "../pages/settings/PublishSettings";
import JobProgress from "./JobProgress";

// Runs also start on their own every 15 minutes, so the tray looks now and then.
const IDLE_POLL_MS = 30_000;

// Settings > Publish shows runs on their rows: while it's mounted the tray stays quiet.
let rowsShowing = 0;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export function usePublishShownInPage(): void {
  useEffect(() => {
    rowsShowing++;
    listeners.forEach((l) => l());
    return () => {
      rowsShowing--;
      listeners.forEach((l) => l());
    };
  }, []);
}

// Publish runs, from Publish now or the scheduler, follow the user off Settings (positioned by StatusTray).
export default function PublishTray() {
  const deployment = useDeploymentMode();
  const modes = useModes();
  const inPage = useSyncExternalStore(subscribe, () => rowsShowing > 0);
  const available = deployment != null && publishVisible(deployment, modes);
  const [running, setRunning] = useState<Destination[]>([]);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!available || inPage) return;
    let live = true;
    api
      .get("/publish/destinations")
      .then((r) => live && setRunning(r.destinations.filter((d) => d.running)))
      .catch(() => {});
    const timer = setTimeout(() => setTick((n) => n + 1), IDLE_POLL_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [available, inPage, tick]);

  if (!available || inPage) return null;
  return (
    <>
      {running.map((d) => (
        <PublishRun key={d.id} dest={d} onEnded={() => setTick((n) => n + 1)} />
      ))}
    </>
  );
}

function PublishRun({ dest, onEnded }: { dest: Destination; onEnded: () => void }) {
  const { t } = useTranslation();
  const base = `/publish/destinations/${dest.id}`;
  const job = useJobPoll<PublishStatus>(`${base}/status`, { onFinish: onEnded });
  const s = job.status;
  // A preview counts in its panel; only real sends show here.
  if (!s?.running || s.dryRun) return null;
  return (
    <div
      role="status"
      aria-label={t("settings.publish.trayLabel", { name: dest.name })}
      className="w-96 max-w-full rounded-panel border border-line bg-surface p-3 shadow-sm"
    >
      <p className="mb-1 truncate text-subheadline text-ink" title={dest.name}>
        {t("settings.publish.trayLabel", { name: dest.name })}
      </p>
      <JobProgress
        compact
        status={s}
        phases={{
          checking: t("settings.publish.phase.checking"),
          sending: { label: t("settings.publish.phase.sending"), progress: "count" },
        }}
        onCancel={() => void job.cancel(`${base}/cancel`)}
        cancelling={job.cancelling}
      />
    </div>
  );
}
