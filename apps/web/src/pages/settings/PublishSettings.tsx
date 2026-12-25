// Settings > Publish: where finished edits are sent on their own. One row per destination; its
// panel holds the rules. A run goes on in the background, so leaving this page never stops it.
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PublishCounts } from "@lifer/shared";
import { api, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import FormMessage from "../../components/FormMessage";
import JobProgress from "../../components/JobProgress";
import { usePublishShownInPage } from "../../components/PublishTray";
import { useJobPoll } from "../../hooks/useJobPoll";
import { errorMessage } from "../../lib/errorMessage";
import { formatNumber } from "../../lib/format";
import PublishDestinationPanel, { KindIcon } from "./PublishDestinationPanel";
import { SettingRow, SettingsGroup } from "./shared";

export type Destination = ApiResponse<"/publish/destinations">["destinations"][number];
export type PublishStatus = ApiResponse<"/publish/destinations/{id}/status">;

const NEW = "new";

export default function PublishSettings() {
  const { t } = useTranslation();
  const [destinations, setDestinations] = useState<Destination[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The id of the destination whose panel is open, or NEW.
  const [open, setOpen] = useState<string | null>(null);
  usePublishShownInPage();

  const load = useCallback(() => {
    api
      .get("/publish/destinations")
      .then((r) => {
        setDestinations(r.destinations);
        setError(null);
      })
      .catch((err) => setError(errorMessage(err, t("settings.publish.loadFailed"))));
  }, [t]);
  useEffect(load, [load]);

  const replace = (d: Destination) => setDestinations((all) => all?.map((x) => (x.id === d.id ? d : x)) ?? null);
  if (!destinations) return error ? <FormMessage error={error} /> : null;
  const current = destinations.find((d) => d.id === open) ?? null;

  return (
    <>
      <SettingsGroup title={t("settings.groups.publish")}>
        {destinations.map((d) => (
          <DestinationRow key={d.id} dest={d} onOpen={() => setOpen(d.id)} onChanged={load} />
        ))}
        <SettingRow
          label={destinations.length === 0 ? t("settings.publish.intro") : t("settings.publish.add")}
          control={
            <Button
              size="sm"
              variant={destinations.length === 0 ? "primary" : "secondary"}
              onClick={() => setOpen(NEW)}
            >
              {t("settings.publish.add")}
            </Button>
          }
        />
      </SettingsGroup>
      <PublishDestinationPanel
        // A new destination becomes an existing one in the same panel, so the key stays put.
        key={open === NEW ? NEW : (current?.id ?? "closed")}
        open={open === NEW || current != null}
        dest={current}
        onClose={() => setOpen(null)}
        onSaved={replace}
        onCreated={(d) => {
          setDestinations((all) => [...(all ?? []), d]);
          setOpen(d.id);
        }}
        onRemoved={() => {
          setOpen(null);
          load();
        }}
      />
    </>
  );
}

/** "2,140 sent, 3 waiting for the server": what the last run did, in a line. */
function statusLine(d: Destination, t: ReturnType<typeof useTranslation>["t"]): string {
  if (d.paused) return t("settings.publish.status.paused");
  if (!d.confirmedAt) return t(d.lastRunAt ? "settings.publish.preview.widened" : "settings.publish.status.notSent");
  const c: Partial<PublishCounts> = d.lastCounts ?? {};
  const parts = [
    (c.sent ?? 0) + (c.alreadyThere ?? 0) > 0 &&
      t("settings.publish.status.sent", { count: formatNumber((c.sent ?? 0) + (c.alreadyThere ?? 0)) }),
    (c.waiting ?? 0) > 0 && t("settings.publish.status.waiting", { count: formatNumber(c.waiting!) }),
    (c.failed ?? 0) > 0 && t("settings.publish.status.failed", { count: formatNumber(c.failed!) }),
  ].filter(Boolean);
  if ((d.lastState === "failed" || d.lastState === "waiting") && d.lastReason)
    parts.push(t("settings.publish.status.reason", { reason: d.lastReason }));
  return parts.join(", ");
}

function DestinationRow({ dest, onOpen, onChanged }: { dest: Destination; onOpen: () => void; onChanged: () => void }) {
  const { t } = useTranslation();
  const base = `/publish/destinations/${dest.id}`;
  const job = useJobPoll<PublishStatus>(`${base}/status`, { onFinish: onChanged });
  const running = job.status?.running ?? dest.running;
  // A first send starts with the preview, in the panel.
  const publish = () => (dest.confirmedAt ? void job.start(`${base}/run`) : onOpen());

  return (
    <SettingRow
      label={
        <Button
          variant="ghost"
          size="sm"
          onClick={onOpen}
          tooltip={{ label: dest.name }}
          className="-ml-2 max-w-full min-w-0 !justify-start gap-2"
        >
          <KindIcon kind={dest.kind} />
          <span className="truncate">{dest.name}</span>
        </Button>
      }
      description={statusLine(dest, t)}
      control={
        <Button
          size="sm"
          variant="secondary"
          onClick={publish}
          disabled={running || dest.paused}
          loading={job.starting}
        >
          {t("settings.publish.publishNow")}
        </Button>
      }
    >
      {(running || job.status?.error || job.actionError) && (
        <>
          <JobProgress
            status={job.status}
            phases={{
              checking: t("settings.publish.phase.checking"),
              counting: { label: t("settings.publish.phase.counting"), progress: "count" },
              sending: { label: t("settings.publish.phase.sending"), progress: "count" },
            }}
            onCancel={() => void job.cancel(`${base}/cancel`)}
            cancelling={job.cancelling}
            error={job.status?.error}
          />
          <FormMessage error={job.actionError} />
        </>
      )}
    </SettingRow>
  );
}
