import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { Trans, useTranslation } from "react-i18next";
import { api } from "../../api/client";
import { errorMessage } from "../../lib/errorMessage";
import { buttonClasses } from "../../lib/buttonClasses";
import Button from "../../components/Button";
import FormMessage from "../../components/FormMessage";
import InlineSpinner from "../../components/InlineSpinner";
import JobProgress from "../../components/JobProgress";
import {
  EBIRD_IMPORT_STARTED,
  EBIRD_IMPORT_STATUS_URL,
  useEbirdImportPhases,
  useEbirdImportShownInPage,
  type EbirdImportStatus,
} from "../../components/EbirdImportTray";
import { useJobPoll } from "../../hooks/useJobPoll";
import { SettingRow } from "./shared";

// Species already photographed are never downgraded to seen. The import runs in the background:
// its result and Undo are still here after leaving the page.
export default function EbirdImportRow() {
  const { t } = useTranslation();
  useEbirdImportShownInPage();
  const phases = useEbirdImportPhases();
  const job = useJobPoll<EbirdImportStatus>(EBIRD_IMPORT_STATUS_URL);
  const [error, setError] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const { hash } = useLocation();
  const running = !!job.status?.running;
  const busy = running || job.starting;
  const summary = running ? null : job.status?.result;

  // The add-species dialog links here with #ebird-import; the row sits low on the page.
  useEffect(() => {
    if (hash === "#ebird-import") rowRef.current?.scrollIntoView({ block: "center" });
  }, [hash]);

  async function handleFile(file: File) {
    setError(null);
    const form = new FormData();
    form.append("file", file);
    if (await job.start("/imports/ebird-csv", form)) window.dispatchEvent(new Event(EBIRD_IMPORT_STARTED));
    if (inputRef.current) inputRef.current.value = "";
  }

  // Takes back only the species this import newly marked seen.
  async function undoImport() {
    if (!summary) return;
    setError(null);
    setUndoing(true);
    try {
      await api.post("/imports/ebird-csv/undo", { speciesIds: summary.addedSpeciesIds });
      await job.refresh();
    } catch (err) {
      setError(errorMessage(err, t("settings.ebirdImport.undoFailed")));
    } finally {
      setUndoing(false);
    }
  }

  return (
    <div id="ebird-import" ref={rowRef}>
      <SettingRow
        label={t("settings.ebirdImport.label")}
        description={
          <Trans
            i18nKey="settings.ebirdImport.description"
            components={{
              a: (
                // eslint-disable-next-line no-restricted-syntax -- baseline, migrate to openExternal() or a shared link component
                <a href="https://ebird.org/downloadMyData" target="_blank" rel="noreferrer" className="underline" />
              ),
            }}
          />
        }
        control={
          <>
            <input
              ref={inputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              id="ebird-csv-input"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleFile(file);
              }}
            />
            <label
              htmlFor="ebird-csv-input"
              aria-disabled={busy || undefined}
              className={buttonClasses(
                "secondary",
                "sm",
                `cursor-pointer ${busy ? "pointer-events-none opacity-50" : ""}`,
              )}
            >
              {busy && <InlineSpinner />}
              {busy ? t("settings.ebirdImport.importing") : t("settings.ebirdImport.chooseFile")}
            </label>
          </>
        }
      >
        <JobProgress status={job.status} phases={phases} error={job.actionError} showCancelled={false} />
        <FormMessage error={error} />
        {summary?.undone != null && (
          <p className="text-footnote text-muted">{t("settings.ebirdImport.undone", { count: summary.undone })}</p>
        )}
        {summary && summary.undone == null && (
          <>
            <p className="text-footnote text-muted">
              {t("settings.ebirdImport.summary", {
                total: summary.uniqueSpecies,
                added: summary.addedSpeciesIds.length,
                already: summary.alreadySeenOrCollected,
                unmatched: summary.unmatched,
              })}
            </p>
            {summary.unmatchedNames.length > 0 && (
              <div className="space-y-1">
                <p className="text-footnote text-muted">{t("settings.ebirdImport.notMatched")}</p>
                {/* A big life list can leave hundreds unmatched: a list that scrolls, not a paragraph. */}
                <ul className="max-h-48 overflow-y-auto rounded-control border border-line px-3 py-1.5 text-footnote italic text-muted">
                  {summary.unmatchedNames.map((name) => (
                    <li key={name} className="break-words py-0.5">
                      {name}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {summary.checklists !== 0 && (
              <p className="text-footnote text-muted">
                {summary.checklists === null
                  ? t("settings.ebirdImport.checklistsFailed")
                  : t("settings.ebirdImport.checklists", { count: summary.checklists })}
              </p>
            )}
            {summary.addedSpeciesIds.length > 0 && (
              <Button variant="secondary" size="sm" onClick={() => void undoImport()} loading={undoing}>
                {t("settings.ebirdImport.undo")}
              </Button>
            )}
          </>
        )}
      </SettingRow>
    </div>
  );
}
