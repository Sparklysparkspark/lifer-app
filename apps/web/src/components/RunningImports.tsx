import { useId } from "react";
import { useTranslation } from "react-i18next";
import { folderName } from "@lifer/shared";
import { controlImportJob, isActive, type ImportJob } from "../lib/importJobs";
import { formatBytes, formatNumber } from "../lib/format";
import { ignore } from "../lib/ignore";
import ProgressBar from "./ProgressBar";
import Button from "./Button";

// Every import running in the background, each with its own Pause or Resume and Cancel (Clear once
// finished): on the Import page, and the running ones in the Activity tray.
export default function RunningImports({ jobs, compact = false }: { jobs: ImportJob[]; compact?: boolean }) {
  const { t } = useTranslation();
  const headingId = useId();
  if (jobs.length === 0) return null;
  const running = jobs.filter(isActive).length;
  return (
    <section aria-labelledby={headingId} className={compact ? "space-y-2" : "space-y-3"}>
      <h2 id={headingId} className="text-callout text-muted">
        {compact
          ? t("import.jobs.running", { count: running, formatted: formatNumber(running) })
          : t("import.jobs.title")}
      </h2>
      <ul className="space-y-3">
        {jobs.map((job) => (
          <JobLine key={job.id} job={job} compact={compact} />
        ))}
      </ul>
    </section>
  );
}

// Compact (the narrow tray): the buttons go under the words rather than beside them.
function JobLine({ job, compact }: { job: ImportJob; compact: boolean }) {
  const { t } = useTranslation();
  const nameId = useId();
  const n = (v: number) => formatNumber(v);
  const first = job.paths[0];
  const name = !first
    ? t("import.jobs.library")
    : job.paths.length === 1
      ? folderName(first)
      : t("import.jobs.andMore", {
          name: folderName(first),
          count: job.paths.length - 1,
          formatted: n(job.paths.length - 1),
        });
  const detail =
    job.state === "scanning"
      ? job.found === 0
        ? t("import.jobs.finding")
        : t("import.jobs.found", { count: job.found, formatted: n(job.found) })
      : job.state === "copying"
        ? t("import.jobs.copying", { copied: formatBytes(job.processed), total: formatBytes(job.total) })
        : job.state === "running"
          ? t("import.jobs.reading", { processed: n(job.processed), total: n(job.total) })
          : job.state === "paused"
            ? job.total > 0
              ? t("import.jobs.pausedAt", { processed: n(job.processed), total: n(job.total) })
              : t("import.jobs.paused")
            : job.state === "offline"
              ? t("import.jobs.offline")
              : job.state === "done"
                ? t("import.jobs.done")
                : (job.error ?? t("import.jobs.failed"));
  const active = isActive(job);
  const act = (action: "pause" | "resume" | "cancel") => () =>
    void controlImportJob(job.id, action).catch(ignore("Couldn't change an import"));
  const toggle = act(job.state === "paused" ? "resume" : "pause");
  const cancel = act("cancel");
  return (
    <li className={compact ? "space-y-2" : "flex items-start gap-3"}>
      <div className="min-w-0 flex-1 space-y-1">
        <p id={nameId} className="truncate text-callout text-ink" title={job.paths.join("\n")}>
          {name}
        </p>
        <p className="wrap-anywhere text-footnote text-muted">{detail}</p>
        {active && job.state !== "offline" && (
          <ProgressBar
            size="xs"
            label={name}
            // Only finding photos has no end to measure against.
            determinate={job.state !== "scanning"}
            value={job.state === "scanning" || job.total === 0 ? null : job.processed / job.total}
          />
        )}
      </div>
      <div className="flex shrink-0 gap-2">
        {/* A copy can't pause, only be cancelled. */}
        {active && job.state !== "copying" && (
          <Button variant="secondary" size="sm" aria-describedby={nameId} onClick={toggle}>
            {job.state === "paused" ? t("import.jobs.resume") : t("import.jobs.pause")}
          </Button>
        )}
        <Button variant="secondary" size="sm" aria-describedby={nameId} onClick={cancel}>
          {active ? t("import.jobs.cancel") : t("import.jobs.clear")}
        </Button>
      </div>
    </li>
  );
}
