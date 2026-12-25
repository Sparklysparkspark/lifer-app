import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { JobStatus } from "@lifer/shared";
import type { ApiResponse } from "../api/client";
import { useJobPoll } from "../hooks/useJobPoll";
import { useModes } from "../hooks/useModes";
import JobProgress from "./JobProgress";

type AddStatus = JobStatus & ApiResponse<"/library/set-aside/add-as-general/status">;

/** Fired by whoever starts adding left-out photos to a mode, so the tray starts following it. */
export const SET_ASIDE_ADD_STARTED = "lifer:set-aside-add-started";

export default function SetAsideAddTray() {
  const modes = useModes();
  return modes.includes("general") || modes.includes("vehicles") ? <AddTray /> : null;
}

// Left-out photos being added as General or Vehicle photos, with Cancel; the page that started it
// shows the done toast with Undo.
function AddTray() {
  const { t } = useTranslation();
  const job = useJobPoll<AddStatus>("/library/set-aside/add-as-general/status");
  const { refresh } = job;
  useEffect(() => {
    const follow = () => void refresh();
    window.addEventListener(SET_ASIDE_ADD_STARTED, follow);
    return () => window.removeEventListener(SET_ASIDE_ADD_STARTED, follow);
  }, [refresh]);

  const s = job.status;
  if (!s?.running) return null;
  return (
    <div
      role="status"
      aria-label={t("settings.reimport.leftOut.addingTray")}
      className="w-96 max-w-full rounded-panel border border-line bg-surface p-3 shadow-sm"
    >
      <JobProgress
        compact
        status={{ ...s, phase: null, processed: s.added, total: s.added + s.left, cancelRequested: job.cancelling }}
        fallbackLabel={t("settings.reimport.leftOut.addingTray")}
        onCancel={() => void job.cancel("/library/set-aside/add-as-general/cancel")}
        cancelling={job.cancelling}
      />
    </div>
  );
}
