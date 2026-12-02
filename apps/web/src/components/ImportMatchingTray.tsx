import { useTranslation } from "react-i18next";
import { useImportMatching } from "../lib/importMatching";
import { formatNumber } from "../lib/format";
import ProgressBar from "./ProgressBar";
import Button from "./Button";

// The Import page's species matching in the Activity tray, with its Pause, so a long one is never
// hidden. Matching belongs to the page and stops when it's left.
export default function ImportMatchingTray() {
  const { t } = useTranslation();
  const matching = useImportMatching();
  if (!matching) return null;
  const { matched, total, paused, setPaused } = matching;
  return (
    <div
      role="status"
      aria-label={t("import.matchingTray.label")}
      className="w-96 max-w-full space-y-2 rounded-panel border border-line bg-surface p-3 shadow-sm"
    >
      <p className="text-callout text-ink">
        {t(paused ? "import.matchingTray.paused" : "import.matchingTray.progress", {
          matched: formatNumber(matched),
          total: formatNumber(total),
        })}
      </p>
      <ProgressBar value={total > 0 ? matched / total : 0} size="xs" label={t("import.matchingTray.label")} />
      <Button variant="secondary" size="sm" onClick={() => setPaused(!paused)}>
        {paused ? t("import.rows.resumeMatching") : t("import.rows.pauseMatching")}
      </Button>
    </div>
  );
}
