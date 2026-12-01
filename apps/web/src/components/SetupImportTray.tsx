import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { JobStatus } from "@lifer/shared";
import { api, type ApiResponse } from "../api/client";
import { SETUP_IMPORT_STARTED, followSetupImport, followingSetupImport } from "../lib/setupImport";
import { useJobPoll } from "../hooks/useJobPoll";
import JobProgress from "./JobProgress";

type InPlaceStatus = ApiResponse<"/library/import-in-place/status">;

/** Setup's folders importing where they are, on every page (positioned by StatusTray): waiting
 *  for the species lists, then the import's progress. Gone once they're all in. */
export default function SetupImportTray() {
  const { t } = useTranslation();
  const [on, setOn] = useState(followingSetupImport);
  const [state, setState] = useState<InPlaceStatus | null>(null);
  useEffect(() => {
    const start = () => setOn(true);
    window.addEventListener(SETUP_IMPORT_STARTED, start);
    return () => window.removeEventListener(SETUP_IMPORT_STARTED, start);
  }, []);
  useEffect(() => {
    if (!on) return;
    let live = true;
    const look = () =>
      api
        .get("/library/import-in-place/status")
        .then((s) => {
          if (!live) return;
          setState(s);
          if (s.queued === 0 && !s.scanning) {
            followSetupImport(false);
            setOn(false);
          }
        })
        .catch(() => {});
    void look();
    const timer = setInterval(() => void look(), 3000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [on]);
  const scan = useJobPoll<JobStatus<{ imported?: number }>>(on && state?.scanning ? "/library/reimport/status" : null);
  if (!on || !state) return null;
  return (
    <div
      role="status"
      aria-label={t("onboarding.photos.importing")}
      className="w-96 max-w-full rounded-panel border border-line bg-surface p-3 text-footnote shadow-sm"
    >
      {state.scanning && scan.status?.running ? (
        <JobProgress compact status={scan.status} phases={{}} fallbackLabel={t("onboarding.photos.importing")} />
      ) : (
        <p className="text-muted">{t("onboarding.photos.importWaiting")}</p>
      )}
    </div>
  );
}
