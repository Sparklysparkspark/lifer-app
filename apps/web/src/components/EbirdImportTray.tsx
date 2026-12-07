import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { ApiResponse } from "../api/client";
import { useJobPoll } from "../hooks/useJobPoll";
import { useToast } from "../hooks/useToast";
import { errorMessage } from "../lib/errorMessage";
import JobProgress from "./JobProgress";

export type EbirdImportStatus = ApiResponse<"/imports/ebird-csv/status">;

export const EBIRD_IMPORT_STATUS_URL = "/imports/ebird-csv/status";
/** Fired by whoever starts an import, so the tray starts following it. */
export const EBIRD_IMPORT_STARTED = "lifer:ebird-import-started";
const IMPORT_ROW = "/settings/species#ebird-import";

// The settings rows showing the import in place: while one is mounted the tray stays quiet.
let rowsShowing = 0;
export function useEbirdImportShownInPage(): void {
  useEffect(() => {
    rowsShowing++;
    return () => {
      rowsShowing--;
    };
  }, []);
}

export function useEbirdImportPhases() {
  const { t } = useTranslation();
  return { species: t("settings.ebirdImport.phase.species"), checklists: t("settings.ebirdImport.phase.checklists") };
}

// An eBird import that follows the user off the Settings page (positioned by StatusTray), and a
// toast when it ends there, with Show to see the summary and Undo.
export default function EbirdImportTray() {
  const { t } = useTranslation();
  const toast = useToast();
  const navigate = useNavigate();
  const phases = useEbirdImportPhases();
  const job = useJobPoll<EbirdImportStatus>(EBIRD_IMPORT_STATUS_URL, {
    onFinish: (status) => {
      if (rowsShowing > 0 || status.cancelled) return;
      if (status.error)
        toast.show(errorMessage(status.error, t("settings.ebirdImport.failed")), { tone: "error", durationMs: null });
      else if (status.result)
        toast.show(t("settings.ebirdImport.done", { count: status.result.addedSpeciesIds.length }), {
          tone: "success",
          actions: [{ label: t("settings.ebirdImport.show"), onClick: () => navigate(IMPORT_ROW) }],
        });
    },
  });
  const { refresh } = job;
  useEffect(() => {
    const follow = () => void refresh();
    window.addEventListener(EBIRD_IMPORT_STARTED, follow);
    return () => window.removeEventListener(EBIRD_IMPORT_STARTED, follow);
  }, [refresh]);

  if (!job.status?.running || rowsShowing > 0) return null;
  return (
    <div
      role="status"
      aria-label={t("settings.ebirdImport.trayLabel")}
      className="w-96 max-w-full rounded-panel border border-line bg-surface p-3 shadow-sm"
    >
      <JobProgress compact status={job.status} phases={phases} />
    </div>
  );
}
