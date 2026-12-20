import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import type { JobStatus } from "@lifer/shared";
import { api, type ApiResponse } from "../api/client";
import { SETUP_IMPORT_STARTED, followSetupImport, followingSetupImport } from "../lib/setupImport";
import { useDeploymentMode } from "../hooks/useDeploymentMode";
import { useJobPoll } from "../hooks/useJobPoll";
import { useToast } from "../hooks/useToast";
import JobProgress from "./JobProgress";

type InPlaceStatus = ApiResponse<"/library/import-in-place/status">;

/** Setup's folders importing where they are, on every page (positioned by StatusTray): waiting
 *  for the species lists, then the import's progress. Once they're all in, photos it couldn't name
 *  are pointed out, since they wait on the Review page rather than showing in the Gallery. */
export default function SetupImportTray() {
  const { t } = useTranslation();
  const [on, setOn] = useState(followingSetupImport);
  const [state, setState] = useState<InPlaceStatus | null>(null);
  // A Lightroom catalogue's marks, applied once its photos are in (desktop only).
  const desktop = useDeploymentMode(false) === "desktop";
  const [marks, setMarks] = useState(false);
  const toast = useToast();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const where = useRef(pathname);
  useEffect(() => {
    where.current = pathname;
  }, [pathname]);
  useEffect(() => {
    const start = () => setOn(true);
    window.addEventListener(SETUP_IMPORT_STARTED, start);
    return () => window.removeEventListener(SETUP_IMPORT_STARTED, start);
  }, []);
  useEffect(() => {
    if (!on) return;
    let live = true;
    const look = () =>
      Promise.all([
        api.get("/library/import-in-place/status"),
        desktop ? api.get("/lightroom/import-all").then((r) => r.waiting) : false,
      ])
        .then(([s, waiting]) => {
          if (!live) return;
          setState(s);
          setMarks(waiting);
          if (s.queued === 0 && !s.scanning && !waiting) {
            followSetupImport(false);
            setOn(false);
            void api.get("/library/set-aside").then(
              ({ total }) =>
                total > 0 &&
                // The Import pages open the matching themselves.
                !where.current.startsWith("/import") &&
                toast.show(t("onboarding.photos.needSpecies", { count: total }), {
                  durationMs: null,
                  actions: [{ label: t("onboarding.photos.matchSpecies"), onClick: () => navigate("/review") }],
                }),
              () => {},
            );
          }
        })
        .catch(() => {});
    void look();
    const timer = setInterval(() => void look(), 3000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [on, desktop, t, toast, navigate]);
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
        <p className="text-muted">
          {t(
            marks && state.queued === 0 && !state.scanning
              ? "onboarding.photos.addingMarks"
              : state.waitingForSpecies
                ? "onboarding.photos.importWaiting"
                : "onboarding.photos.importing",
          )}
        </p>
      )}
    </div>
  );
}
