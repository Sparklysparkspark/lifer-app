import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { JobStatus, Mode } from "@lifer/shared";
import { api } from "../../api/client";
import FormMessage from "../../components/FormMessage";
import ProgressBar from "../../components/ProgressBar";
import Switch from "../../components/Switch";
import { useJobPoll } from "../../hooks/useJobPoll";
import { setLocalSettings } from "../../hooks/useSettings";
import { useModes } from "../../hooks/useModes";
import { useToast } from "../../hooks/useToast";
import { ICONS } from "../../components/AppSidebar";
import { errorMessage } from "../../lib/errorMessage";
import { formatNumber } from "../../lib/format";
import { SettingRow, SettingsGroup } from "./shared";

// The modes this build has code for, in display order (the API accepts the same two).
const ROWS = ["wildlife", "general"] as const;
type RowMode = (typeof ROWS)[number];

type WildlifeStatus = JobStatus & { catalogProgress: { processed: number; total: number } | null };

// Shown while Wildlife's species load in the background; the window stays usable.
function WildlifeLoad() {
  const { t } = useTranslation();
  const { status } = useJobPoll<WildlifeStatus>("/settings/modes/wildlife/status", {
    intervalMs: 2000,
    idleIntervalMs: 5000,
  });
  const progress = status?.catalogProgress;
  const loading = !!status && (status.running || (!!progress && progress.processed < progress.total));
  if (!loading) return null;
  const counted = progress && progress.total > 0;
  return (
    <div className="space-y-1">
      <p className="text-subheadline text-muted">
        {counted
          ? t("settings.modes.loadingCount", {
              done: formatNumber(progress.processed),
              total: formatNumber(progress.total),
            })
          : t("settings.modes.loading")}
      </p>
      <ProgressBar value={counted ? progress.processed / progress.total : null} determinate={!!counted} />
    </div>
  );
}

export default function ModesSettings() {
  const { t } = useTranslation();
  const names = { wildlife: t("library.modes.wildlife"), general: t("library.modes.general") };
  const lines = { wildlife: t("settings.modes.wildlife"), general: t("settings.modes.general") };
  const toast = useToast();
  const modes = useModes();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save(next: Mode[]): Promise<boolean> {
    setSaving(true);
    try {
      const res = await api.put("/settings/modes", { modes: next as RowMode[] });
      setLocalSettings({ modes: res.modes });
      setError(null);
      return true;
    } catch (err) {
      setError(errorMessage(err, t("settings.modes.saveFailed")));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function toggle(mode: RowMode, on: boolean) {
    const before = [...modes];
    const next = on ? [...before, mode] : before.filter((m) => m !== mode);
    if (!(await save(next))) return;
    if (!on) {
      toast.show(t("settings.modes.off", { mode: names[mode] }), {
        actions: [{ label: t("settings.modes.undo"), onClick: () => void save(before) }],
      });
    }
  }

  return (
    <SettingsGroup title={t("settings.groups.modes")}>
      {ROWS.map((mode) => {
        const on = modes.includes(mode);
        return (
          <SettingRow
            key={mode}
            label={
              <span className="flex items-center gap-2">
                {/* Each mode's symbol in its own accent (theme.css), whatever the view. */}
                <svg
                  data-mode={mode}
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className="h-[18px] w-[18px] shrink-0 text-accent"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d={ICONS[mode]} />
                </svg>
                <span className="min-w-0 break-words">{names[mode]}</span>
              </span>
            }
            description={lines[mode]}
            control={
              // This row's own accent, whatever the view (theme.css).
              <span data-mode={mode} className="contents">
                <Switch
                  label={names[mode]}
                  checked={on}
                  // The last mode on can't go off: the app always has one.
                  disabled={saving || (on && modes.length === 1)}
                  onChange={(next) => void toggle(mode, next)}
                />
              </span>
            }
          >
            {mode === "wildlife" && on && <WildlifeLoad />}
          </SettingRow>
        );
      })}
      <div className="px-panel py-3">
        <p className="text-subheadline text-muted">{t("settings.modes.footer")}</p>
        <FormMessage error={error} />
      </div>
    </SettingsGroup>
  );
}
