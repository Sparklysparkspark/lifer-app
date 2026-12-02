import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { JobStatus } from "@lifer/shared";
import { api } from "../../api/client";
import Button from "../../components/Button";
import FolderPath from "../../components/FolderPath";
import FormMessage from "../../components/FormMessage";
import JobProgress from "../../components/JobProgress";
import { ManageList, RowThumb, type ManageRow } from "../../components/ManageListPage";
import { useJobPoll } from "../../hooks/useJobPoll";
import { useToast } from "../../hooks/useToast";
import { errorMessage } from "../../lib/errorMessage";
import { formatNumber } from "../../lib/format";
import { SettingRow, SettingsGroup } from "../settings/shared";

export interface InBothItem {
  captureId: string;
  photoId: string | null;
  path: string;
  lrPath: string;
  managed: boolean;
  others: { captureId: string; photoId: string | null; path: string }[];
}

type Kind = "copy" | "offline" | "unsure" | "double";

export interface InBothPreview extends Record<Kind, number> {
  total: number;
  same: number;
  kept: number;
  lists: Record<Kind, InBothItem[]>;
}

type Action = "useLightroom" | "keepLifer" | "same" | "different" | "merge" | "separate";
type FixStatus = JobStatus<{ action: Action; count: number; batchId: string | null }>;

const ACTIONS: Record<Kind, Action[]> = {
  copy: ["useLightroom", "keepLifer"],
  offline: ["keepLifer"],
  unsure: ["same", "different"],
  double: ["merge", "separate"],
};

// Those to act on first; a drive to plug in comes last.
const GROUPS: Kind[] = ["copy", "unsure", "double", "offline"];

const thumb = (photoId: string | null) => <RowThumb src={photoId ? `/api/photos/${photoId}/thumb` : null} alt="" />;

/** Photos the catalogue and Lifer both have: how each is held, and one-click fixes that Undo reverses. */
export default function LightroomInBoth({
  path,
  inBoth,
  busy,
  onChanged,
}: {
  path: string;
  inBoth: InBothPreview;
  busy: boolean;
  /** Reads the catalogue again, after a fix or an undo. */
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [open, setOpen] = useState<ReadonlySet<Kind>>(new Set());
  const allLabel: Record<Action, string> = {
    useLightroom: t("lightroom.inBoth.all.useLightroom"),
    keepLifer: t("lightroom.inBoth.all.keepLifer"),
    same: t("lightroom.inBoth.all.same"),
    different: t("lightroom.inBoth.all.different"),
    merge: t("lightroom.inBoth.all.merge"),
    separate: t("lightroom.inBoth.all.separate"),
  };
  const oneLabel: Record<Action, string> = {
    useLightroom: t("lightroom.inBoth.one.useLightroom"),
    keepLifer: t("lightroom.inBoth.one.keepLifer"),
    same: t("lightroom.inBoth.one.same"),
    different: t("lightroom.inBoth.one.different"),
    merge: t("lightroom.inBoth.one.merge"),
    separate: t("lightroom.inBoth.one.separate"),
  };
  const done: Record<Action, (count: number) => string> = {
    useLightroom: (count) => t("lightroom.inBoth.done.useLightroom", { count }),
    keepLifer: (count) => t("lightroom.inBoth.done.keepLifer", { count }),
    same: (count) => t("lightroom.inBoth.done.same", { count }),
    different: (count) => t("lightroom.inBoth.done.different", { count }),
    merge: (count) => t("lightroom.inBoth.done.merge", { count }),
    separate: (count) => t("lightroom.inBoth.done.separate", { count }),
  };
  const groupText: Record<Kind, { label: string; description: string }> = {
    copy: {
      label: t("lightroom.inBoth.copy.label"),
      description: t("lightroom.inBoth.copy.description"),
    },
    unsure: {
      label: t("lightroom.inBoth.unsure.label"),
      description: t("lightroom.inBoth.unsure.description"),
    },
    double: {
      label: t("lightroom.inBoth.double.label"),
      description: t("lightroom.inBoth.double.description"),
    },
    offline: {
      label: t("lightroom.inBoth.offline.label"),
      description: t("lightroom.inBoth.offline.description"),
    },
  };
  // Same, copies and unsure always; the rest only when there are some.
  const summary = [
    t("lightroom.inBoth.summary.same", { count: inBoth.same }),
    t("lightroom.inBoth.summary.copy", { count: inBoth.copy }),
    inBoth.kept > 0 && t("lightroom.inBoth.summary.kept", { count: inBoth.kept }),
    inBoth.offline > 0 && t("lightroom.inBoth.summary.offline", { count: inBoth.offline }),
    inBoth.double > 0 && t("lightroom.inBoth.summary.double", { count: inBoth.double }),
    t("lightroom.inBoth.summary.unsure", { count: inBoth.unsure }),
  ]
    .filter(Boolean)
    .join(", ");

  const fix = useJobPoll<FixStatus>("/lightroom/in-both", {
    intervalMs: 1000,
    onFinish: (status) => {
      const r = status.result;
      if (!r) return;
      onChanged();
      if (!r.batchId) return void toast.info(t("lightroom.inBoth.nothingChanged"));
      toast.show(done[r.action](r.count), {
        tone: "success",
        actions: [{ label: t("common.undo"), onClick: () => void undo(r.batchId!) }],
      });
    },
  });
  const running = fix.status?.running ?? false;

  async function undo(batchId: string) {
    try {
      await api.post("/lightroom/in-both/undo", { batchId });
      toast.success(t("lightroom.inBoth.undone"));
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err, t("lightroom.inBoth.undoFailed")));
    }
  }

  const act = (action: Action, captureIds?: string[]) =>
    void fix.start("/lightroom/in-both", { path, action, ...(captureIds && { captureIds }) });

  const rowsOf = (kind: Kind): ManageRow[] =>
    inBoth.lists[kind].map((item) => ({
      key: item.captureId,
      thumb: thumb(item.photoId),
      primary: <FolderPath path={item.lrPath} />,
      // Lifer's file, or for a double the other capture's (the one a merge sends to the Trash).
      secondary: (
        <span className="flex min-w-0 gap-1">
          <span className="shrink-0">
            {kind === "double"
              ? t("lightroom.inBoth.alsoIn", { count: item.others.length })
              : t("lightroom.inBoth.liferFile")}
          </span>
          <FolderPath path={kind === "double" ? (item.others[0]?.path ?? "") : item.path} />
        </span>
      ),
      menu: ACTIONS[kind].map((action) => ({
        label: oneLabel[action],
        onSelect: () => act(action, [item.captureId]),
      })),
    }));

  const group = (kind: Kind) => {
    const count = inBoth[kind];
    if (count === 0) return null;
    const listed = inBoth.lists[kind].length;
    const isOpen = open.has(kind);
    return (
      <SettingRow key={kind} label={groupText[kind].label} description={groupText[kind].description}>
        <div className="flex flex-wrap items-center gap-2">
          {/* Secondary, so the page keeps one primary action. */}
          {ACTIONS[kind].map((action) => (
            <Button key={action} size="sm" variant="secondary" onClick={() => act(action)} disabled={busy || running}>
              {allLabel[action]}
            </Button>
          ))}
          {kind === "offline" && (
            <Button size="sm" variant="secondary" onClick={onChanged} disabled={busy || running}>
              {t("lightroom.inBoth.readAgain")}
            </Button>
          )}
          <Button
            size="sm"
            variant="link"
            aria-expanded={isOpen}
            onClick={() =>
              setOpen((prev) => {
                const next = new Set(prev);
                if (isOpen) next.delete(kind);
                else next.add(kind);
                return next;
              })
            }
          >
            {isOpen ? t("lightroom.inBoth.hide") : t("lightroom.inBoth.show")}
          </Button>
        </div>
        {isOpen && (
          <>
            {count > listed && (
              <p className="text-footnote text-muted">
                {t("lightroom.inBoth.firstOf", { shown: formatNumber(listed), total: formatNumber(count) })}
              </p>
            )}
            <ManageList label={groupText[kind].label} rows={rowsOf(kind)} />
          </>
        )}
      </SettingRow>
    );
  };

  if (inBoth.total === 0) return null;
  return (
    <SettingsGroup title={t("lightroom.inBoth.title")}>
      <SettingRow label={t("lightroom.inBoth.photos", { count: inBoth.total })} description={summary}>
        {(running || fix.actionError || fix.status?.error) && (
          <>
            <JobProgress
              status={fix.status}
              phases={{
                reading: { label: t("lightroom.reading"), progress: "none" },
                checking: { label: t("lightroom.inBoth.checking"), progress: "count" },
                fixing: { label: t("lightroom.inBoth.fixing"), progress: "none" },
              }}
            />
            <FormMessage error={fix.actionError ?? fix.status?.error ?? null} />
          </>
        )}
      </SettingRow>
      {GROUPS.map(group)}
    </SettingsGroup>
  );
}
