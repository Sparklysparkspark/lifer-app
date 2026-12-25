import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, apiPath, type ApiBody, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import FilePickArea from "../../components/FilePickArea";
import FormMessage from "../../components/FormMessage";
import Modal from "../../components/Modal";
import { TextArea } from "../../components/TextField";
import { useToast } from "../../hooks/useToast";
import { downloadWithToast } from "../../lib/downloadFile";
import { errorMessage } from "../../lib/errorMessage";
import { formatNumber } from "../../lib/format";
import { useApiRoute } from "../../lib/resource";
import { rosterFormat } from "../sports/rosterCodes";

type Entry = ApiResponse<"/vehicles/events/{id}/entries">["entries"][number];
type Preview = ApiResponse<"/vehicles/events/{id}/entries/preview", "post">;
type Format = ApiBody<"/vehicles/events/{id}/entries/preview", "post">["format"];

const CSV = "csv";
const CODES = "photomechanic";

const PROBLEMS: Record<string, string> = {
  too_large: "vehicles.entries.problem.tooLarge",
  too_many_lines: "vehicles.entries.problem.tooLarge",
  bad_encoding: "vehicles.entries.problem.badFile",
  bad_header: "vehicles.entries.problem.badFile",
  bad_quotes: "vehicles.entries.problem.badLine",
  line_too_long: "vehicles.entries.problem.badLine",
  missing_number: "vehicles.entries.problem.missingNumber",
  bad_number: "vehicles.entries.problem.badNumber",
  missing_name: "vehicles.entries.problem.missingName",
  bad_name: "vehicles.entries.problem.badValue",
  bad_value: "vehicles.entries.problem.badValue",
  duplicate_number: "vehicles.entries.problem.duplicateNumber",
};
const problemText = (code: string) => PROBLEMS[code] ?? PROBLEMS.bad_quotes!;

function EntryRow({ entry }: { entry: Omit<Entry, "line"> }) {
  const details = [entry.team, entry.car, entry.class].filter(Boolean).join(" · ");
  return (
    <li className="px-3 py-2">
      <p className="text-callout wrap-anywhere">
        <span className="tabular-nums text-muted">#{entry.number}</span> {entry.player}
      </p>
      {details && <p className="text-footnote text-muted wrap-anywhere">{details}</p>}
    </li>
  );
}

/** An event's entry list: who drives each car number, for typed codes like =46= in Identify.
 *  A file or pasted text is previewed before it replaces the list; Undo puts the old one back. */
export default function EntryListDialog({
  event,
  onClose,
}: {
  event: { id: string; name: string };
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const list = useApiRoute(apiPath("/vehicles/events/{id}/entries", { id: event.id }));
  const entries = list.data?.entries ?? [];
  const [pasted, setPasted] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = apiPath("/vehicles/events/{id}/entries", { id: event.id });

  async function look(text: string, format: Format) {
    setBusy(true);
    setError(null);
    try {
      setPreview(await api.post(apiPath("/vehicles/events/{id}/entries/preview", { id: event.id }), { text, format }));
    } catch (err) {
      setError(errorMessage(err, t("vehicles.entries.failed")));
    } finally {
      setBusy(false);
    }
  }

  // Replaces the list; the toast's Undo puts back the one before.
  async function save(next: Omit<Entry, "line">[], done: string) {
    setBusy(true);
    setError(null);
    try {
      const { entries: before } = await api.put(path, {
        entries: next.map(({ number, player, team, car, class: cls }) => ({ number, player, team, car, class: cls })),
      });
      toast.show(done, {
        tone: "success",
        actions: [
          {
            label: t("common.undo"),
            onClick: () =>
              void api
                .put(path, { entries: before })
                .catch((err) => toast.error(errorMessage(err, t("vehicles.entries.failed")))),
          },
        ],
      });
      onClose();
    } catch (err) {
      setError(errorMessage(err, t("vehicles.entries.failed")));
      setBusy(false);
    }
  }

  const fileProblem = preview?.problems.find((p) => p.line === 0 || p.code === "bad_header");
  const skipped = preview?.problems.filter((p) => p.line > 0) ?? [];
  const exportAs = (format: Format) =>
    void downloadWithToast(
      toast,
      `/api${apiPath("/vehicles/events/{id}/entries/export", { id: event.id }, { format })}`,
      `${event.name}.${format === "csv" ? "csv" : "txt"}`,
    );

  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title={t("vehicles.entries.title")}
      footer={
        preview ? (
          <>
            <Button variant="secondary" onClick={() => setPreview(null)}>
              {t("vehicles.entries.back")}
            </Button>
            <Button
              loading={busy}
              disabled={!!fileProblem || preview.entries.length === 0}
              onClick={() =>
                void save(
                  preview.entries,
                  t("vehicles.entries.saved", {
                    count: preview.entries.length,
                    shown: formatNumber(preview.entries.length),
                  }),
                )
              }
            >
              {t("vehicles.entries.save", {
                count: preview.entries.length,
                shown: formatNumber(preview.entries.length),
              })}
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              {t("common.done")}
            </Button>
            <Button
              variant={pasted.trim() ? "primary" : "secondary"}
              loading={busy}
              disabled={!pasted.trim()}
              onClick={() => void look(pasted, rosterFormat("", pasted))}
            >
              {t("vehicles.entries.preview")}
            </Button>
          </>
        )
      }
    >
      <p className="mb-3 text-footnote text-muted wrap-anywhere">{event.name}</p>
      {preview ? (
        fileProblem ? (
          <FormMessage error={t(problemText(fileProblem.code))} />
        ) : (
          <div className="space-y-3">
            <p className="text-footnote text-muted">
              {entries.length > 0
                ? t("vehicles.entries.replaces", { count: entries.length, shown: formatNumber(entries.length) })
                : t("vehicles.entries.adds")}
            </p>
            <ul className="max-h-96 divide-y divide-line overflow-y-auto rounded-panel border border-line">
              {preview.entries.map((e) => (
                <EntryRow key={e.number} entry={e} />
              ))}
            </ul>
            {skipped.length > 0 && (
              <div className="space-y-1">
                <p className="text-footnote font-medium">
                  {t("vehicles.entries.skipped", { count: skipped.length, shown: formatNumber(skipped.length) })}
                </p>
                <ul className="max-h-32 overflow-y-auto text-footnote text-muted">
                  {skipped.map((p) => (
                    <li key={`${p.line}-${p.code}`}>
                      {t("vehicles.entries.lineProblem", {
                        line: formatNumber(p.line),
                        problem: t(problemText(p.code)),
                      })}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )
      ) : (
        <div className="space-y-4">
          {entries.length > 0 && (
            <section className="space-y-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h3 className="flex-1 text-callout font-semibold text-ink">
                  {t("vehicles.entries.count", { count: entries.length, shown: formatNumber(entries.length) })}
                </h3>
                <Button variant="link" size="sm" onClick={() => exportAs(CSV)}>
                  {t("vehicles.entries.exportCsv")}
                </Button>
                <Button variant="link" size="sm" onClick={() => exportAs(CODES)}>
                  {t("vehicles.entries.exportCodes")}
                </Button>
                <Button
                  variant="link"
                  size="sm"
                  disabled={busy}
                  onClick={() => void save([], t("vehicles.entries.cleared"))}
                >
                  {t("vehicles.entries.clear")}
                </Button>
              </div>
              <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-panel border border-line">
                {entries.map((e) => (
                  <EntryRow key={e.number} entry={e} />
                ))}
              </ul>
            </section>
          )}
          {list.data && entries.length === 0 && (
            <p className="text-callout text-muted">{t("vehicles.entries.empty")}</p>
          )}
          <FilePickArea
            compact
            single
            accept=".txt,.csv,.tsv,text/plain,text/csv"
            prompt={t(entries.length > 0 ? "vehicles.entries.promptReplace" : "vehicles.entries.prompt")}
            hint={t("vehicles.entries.hint")}
            onFiles={(files) => {
              const f = files[0];
              if (f) void f.text().then((text) => look(text, rosterFormat(f.name, text)));
            }}
          />
          <label className="block space-y-1">
            <span className="text-footnote font-medium">{t("vehicles.entries.paste")}</span>
            <TextArea
              rows={5}
              className="w-full font-mono"
              value={pasted}
              placeholder={t("vehicles.entries.pastePlaceholder")}
              onChange={(e) => setPasted(e.target.value)}
            />
          </label>
        </div>
      )}
      <FormMessage error={error} className="mt-2" />
    </Modal>
  );
}
