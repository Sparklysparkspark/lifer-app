import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SPORTS } from "@lifer/shared";
import { api, apiPath, type ApiBody, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import FilePickArea from "../../components/FilePickArea";
import FormMessage from "../../components/FormMessage";
import Modal from "../../components/Modal";
import Select from "../../components/Select";
import { errorMessage } from "../../lib/errorMessage";
import { formatDateSpan, formatNumber, formatTakenAt, metaLine } from "../../lib/format";

type Preview = ApiResponse<"/sports/schedule/preview", "post">;
export type ScheduleBody = ApiBody<"/sports/schedule/preview", "post">;

const MAX_BYTES = 2_000_000;

/** Picks a league's calendar file, shows what it would add, then hands the save to the page's job. */
export default function ScheduleImportDialog({
  defaultSport,
  onClose,
  onSave,
}: {
  defaultSport: string;
  onClose: () => void;
  /** Starts the background save; resolves false when it couldn't start. */
  onSave: (body: ScheduleBody) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [sport, setSport] = useState(defaultSport);
  const [text, setText] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const body = (fileText: string, s = sport): ScheduleBody => ({
    text: fileText,
    sport: s as ScheduleBody["sport"],
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });

  async function look(file: File) {
    setError(null);
    setPreview(null);
    if (file.size > MAX_BYTES) return setError(t("sportsEvents.schedule.tooLarge"));
    setBusy(true);
    try {
      const fileText = await file.text();
      setText(fileText);
      setPreview(await api.post(apiPath("/sports/schedule/preview", {}), body(fileText, sport || "other")));
    } catch (err) {
      setError(errorMessage(err, t("sportsEvents.schedule.failed")));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!text) return;
    setBusy(true);
    if (await onSave(body(text))) return onClose();
    setBusy(false);
    setError(t("sportsEvents.schedule.failed"));
  }

  const fresh = preview?.events.filter((e) => !e.existing).length ?? 0;
  const existing = (preview?.events.length ?? 0) - fresh;
  const problem =
    preview?.problem === "too_large"
      ? t("sportsEvents.schedule.tooLarge")
      : preview?.problem === "not_calendar"
        ? t("sportsEvents.schedule.notCalendar")
        : null;

  return (
    <Modal
      open
      onClose={onClose}
      title={t("sportsEvents.schedule.title")}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => void save()} loading={busy} disabled={!preview || !!problem || fresh === 0 || !sport}>
            {t("sportsEvents.schedule.save", { count: fresh })}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Select
          variant="form"
          label={t("sportsEvents.schedule.sport")}
          className="w-full"
          value={sport}
          onChange={(e) => setSport(e.target.value)}
        >
          {!sport && <option value="">{t("sportsTeams.chooseSport")}</option>}
          {SPORTS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
        <FilePickArea
          compact
          single
          accept=".ics,text/calendar"
          prompt={t("sportsEvents.schedule.prompt")}
          hint={t("sportsEvents.schedule.hint")}
          onFiles={(files) => {
            const f = files[0];
            if (f) void look(f);
          }}
        />
        {problem ? (
          <FormMessage error={problem} />
        ) : (
          preview && (
            <div className="space-y-2">
              <p className="text-footnote font-medium">
                {existing > 0
                  ? t("sportsEvents.schedule.summaryExisting", {
                      count: fresh,
                      fresh: formatNumber(fresh),
                      existing: formatNumber(existing),
                    })
                  : t("sportsEvents.schedule.summary", { count: fresh, fresh: formatNumber(fresh) })}
              </p>
              {preview.events.length > 0 && (
                <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-panel border border-line">
                  {preview.events.map((e, i) => {
                    const when = e.startsAt
                      ? formatTakenAt(e.startsAt, true)
                      : formatDateSpan(e.date, e.endDate, undefined, true);
                    const line = metaLine([when, e.venue, e.existing && t("sportsEvents.schedule.already")]);
                    return (
                      <li key={i} className={`space-y-0.5 px-3 py-2 ${e.existing ? "text-muted" : ""}`}>
                        <p className="break-words text-callout">{e.name}</p>
                        <p className="break-words text-footnote text-muted">{line}</p>
                      </li>
                    );
                  })}
                </ul>
              )}
              {preview.truncated && <p className="text-footnote text-muted">{t("sportsEvents.schedule.truncated")}</p>}
              {preview.skipped > 0 && (
                <p className="text-footnote text-muted">
                  {t("sportsEvents.schedule.skipped", { count: preview.skipped, n: formatNumber(preview.skipped) })}
                </p>
              )}
            </div>
          )
        )}
        <FormMessage error={error} />
      </div>
    </Modal>
  );
}
