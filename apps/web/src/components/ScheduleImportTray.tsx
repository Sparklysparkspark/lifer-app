import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { api, apiPath, type ApiResponse } from "../api/client";
import { useJobPoll } from "../hooks/useJobPoll";
import { useModes } from "../hooks/useModes";
import { useToast } from "../hooks/useToast";
import { errorMessage } from "../lib/errorMessage";
import { formatNumber } from "../lib/format";
import JobProgress from "./JobProgress";

export type ScheduleStatus = ApiResponse<"/sports/schedule/status">;
type ScheduleResult = NonNullable<ScheduleStatus["result"]>;

export const SCHEDULE_STATUS_URL = "/sports/schedule/status";
export const SCHEDULE_CANCEL_URL = "/sports/schedule/cancel";
/** Fired by whoever starts a schedule, so the tray starts following it. */
export const SCHEDULE_STARTED = "lifer:sports-schedule-started";

// The Events page shows the run in place: while it's mounted the tray stays quiet.
let pageShowing = 0;
export function useScheduleShownInPage(): void {
  useEffect(() => {
    pageShowing++;
    return () => {
      pageShowing--;
    };
  }, []);
}

/** The done toast with Undo, from the Events page or the tray. */
export function useScheduleDoneToast() {
  const { t } = useTranslation();
  const toast = useToast();
  return (status: ScheduleStatus, afterUndo?: () => void, show?: () => void) => {
    const result: ScheduleResult | null | undefined = status.result;
    if (status.cancelled) return;
    if (status.error) toast.error(errorMessage(status.error, t("sportsEvents.schedule.failed")));
    else if (result)
      toast.show(t("sportsEvents.schedule.done", { count: result.created, n: formatNumber(result.created) }), {
        actions: [
          ...(show ? [{ label: t("common.view"), onClick: show }] : []),
          {
            label: t("common.undo"),
            onClick: () =>
              void api
                .post(apiPath("/sports/schedule/undo", {}), { tripIds: result.tripIds, seasonIds: result.seasonIds })
                .then(() => afterUndo?.())
                .catch((err: unknown) => toast.error(errorMessage(err, t("sportsEvents.undoFailed")))),
          },
        ],
      });
  };
}

export default function ScheduleImportTray() {
  return useModes().includes("sports") ? <ScheduleTray /> : null;
}

// A schedule being added follows the user off the Events page (positioned by StatusTray), and its
// end toasts there with Undo.
function ScheduleTray() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const done = useScheduleDoneToast();
  const job = useJobPoll<ScheduleStatus>(SCHEDULE_STATUS_URL, {
    onFinish: (status) => pageShowing === 0 && done(status, undefined, () => navigate("/sports")),
  });
  const { refresh } = job;
  useEffect(() => {
    const follow = () => void refresh();
    window.addEventListener(SCHEDULE_STARTED, follow);
    return () => window.removeEventListener(SCHEDULE_STARTED, follow);
  }, [refresh]);

  if (!job.status?.running || pageShowing > 0) return null;
  return (
    <div
      role="status"
      aria-label={t("sportsEvents.schedule.progress")}
      className="w-96 max-w-full rounded-panel border border-line bg-surface p-3 shadow-sm"
    >
      <JobProgress
        compact
        status={job.status}
        fallbackLabel={t("sportsEvents.schedule.progress")}
        onCancel={() => void job.cancel(SCHEDULE_CANCEL_URL)}
        cancelling={job.cancelling}
      />
    </div>
  );
}
