import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, apiPath, type ApiBody, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import FilePickArea from "../../components/FilePickArea";
import FormMessage from "../../components/FormMessage";
import Modal from "../../components/Modal";
import Select from "../../components/Select";
import TextField, { TextArea } from "../../components/TextField";
import { errorMessage } from "../../lib/errorMessage";
import { formatNumber } from "../../lib/format";
import { rosterFormat } from "./rosterCodes";
import { useUndoable } from "./useSportsEvents";

type RosterLine = ApiResponse<"/sports/teams/{id}/roster">["roster"][number];
type Preview = ApiResponse<"/sports/teams/{id}/roster/preview", "post">;
type Format = ApiBody<"/sports/teams/{id}/roster/preview", "post">["format"];

const PROBLEMS = {
  too_large: "sportsTeams.import.problem.tooLarge",
  too_many_lines: "sportsTeams.import.problem.tooLarge",
  bad_encoding: "sportsTeams.import.problem.badFile",
  bad_header: "sportsTeams.import.problem.badFile",
  bad_quotes: "sportsTeams.import.problem.badLine",
  line_too_long: "sportsTeams.import.problem.badLine",
  missing_number: "sportsTeams.import.problem.missingNumber",
  bad_number: "sportsTeams.import.problem.badNumber",
  missing_name: "sportsTeams.import.problem.missingName",
  bad_name: "sportsTeams.import.problem.badName",
  duplicate_number: "sportsTeams.import.problem.duplicateNumber",
  number_taken: "sportsTeams.import.problem.numberTaken",
  name_taken: "sportsTeams.import.problem.nameTaken",
} as const;

export default function RosterImportDialog({
  team,
  seasonId,
  lines,
  onClose,
  after,
}: {
  team: { id: string; name: string };
  seasonId: string | null;
  /** The roster as it is, so Undo can put it back. */
  lines: RosterLine[];
  onClose: () => void;
  after: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const run = useUndoable(after);
  const [pasted, setPasted] = useState("");
  const [file, setFile] = useState<{ text: string; format: Format } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pick, setPick] = useState("");
  // Names the user changed in the preview, by file line.
  const [names, setNames] = useState<Map<number, string>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const body = (text: string, format: Format, which = pick) => ({
    text,
    format,
    seasonId,
    ...(which ? { team: which } : {}),
  });

  async function look(text: string, format: Format, which = pick) {
    setBusy(true);
    setError(null);
    try {
      setFile({ text, format });
      setPreview(
        await api.post(apiPath("/sports/teams/{id}/roster/preview", { id: team.id }), body(text, format, which)),
      );
      setNames(new Map());
    } catch (err) {
      setError(errorMessage(err, t("sportsTeams.import.failed")));
    } finally {
      setBusy(false);
    }
  }

  const fileProblem = preview?.problems.find((p) => p.line === 0 || p.code === "bad_header");
  const saving = (preview?.rows ?? []).filter((r) => (preview!.teams.length <= 1 ? true : !r.team || r.team === pick));
  const needsTeam = (preview?.teams.length ?? 0) > 1 && !pick;
  const problemsAt = new Map<number, Preview["problems"]>();
  for (const p of preview?.problems ?? []) problemsAt.set(p.line, [...(problemsAt.get(p.line) ?? []), p]);
  const skipped = (preview?.problems ?? []).filter((p) => p.line > 0 && !saving.some((r) => r.line === p.line));

  async function save() {
    if (!file || !preview) return;
    setBusy(true);
    // Edited names go as plain lines for the chosen team; the file's own team and season columns
    // don't matter here, the page's team and season do.
    const edited = names.size > 0;
    const text = edited
      ? saving.map((r) => `${r.number} ${(r.line && names.get(r.line)) || r.name}`).join("\n") + "\n"
      : file.text;
    const sent = edited ? { text, format: "lines" as const, seasonId } : body(file.text, file.format);
    const ok = await run(
      async () => void (await api.post(apiPath("/sports/teams/{id}/roster/import", { id: team.id }), sent)),
      async () => {
        const now = (
          await api.get(apiPath("/sports/teams/{id}/roster", { id: team.id }, seasonId ? { seasonId } : {}))
        ).roster.filter((l) => l.seasonId === seasonId);
        const was = new Map(lines.map((l) => [l.playerId, l]));
        for (const l of now) {
          const old = was.get(l.playerId);
          if (!old) await api.delete(apiPath("/sports/roster/{id}", { id: l.id }));
          else if (old.number !== l.number)
            await api.post(apiPath("/sports/teams/{id}/roster", { id: team.id }), {
              name: old.name,
              number: old.number,
              position: old.position,
              seasonId,
            });
        }
      },
      t("sportsTeams.import.done", { count: saving.length, team: team.name }),
      t("sportsTeams.import.failed"),
    );
    setBusy(false);
    if (ok) onClose();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t("sportsTeams.import.title", { team: team.name })}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          {preview ? (
            <Button
              onClick={() => void save()}
              loading={busy}
              disabled={!!fileProblem || needsTeam || saving.length === 0}
            >
              {t("sportsTeams.import.save", { count: saving.length })}
            </Button>
          ) : (
            <Button
              onClick={() => void look(pasted, rosterFormat("", pasted))}
              loading={busy}
              disabled={!pasted.trim()}
            >
              {t("sportsTeams.import.preview")}
            </Button>
          )}
        </>
      }
    >
      {!preview ? (
        <div className="space-y-4">
          <FilePickArea
            compact
            single
            accept=".txt,.csv,.tsv,text/plain,text/csv"
            prompt={t("sportsTeams.import.prompt")}
            hint={t("sportsTeams.import.hint")}
            onFiles={(files) => {
              const f = files[0];
              if (f) void f.text().then((text) => look(text, rosterFormat(f.name, text)));
            }}
          />
          <label className="block space-y-1">
            <span className="text-footnote font-medium">{t("sportsTeams.import.paste")}</span>
            <TextArea
              rows={6}
              className="w-full font-mono"
              value={pasted}
              placeholder={t("sportsTeams.import.pastePlaceholder")}
              onChange={(e) => setPasted(e.target.value)}
            />
          </label>
        </div>
      ) : fileProblem ? (
        <FormMessage error={t(PROBLEMS[fileProblem.code as keyof typeof PROBLEMS] ?? PROBLEMS.bad_header)} />
      ) : (
        <div className="space-y-3">
          {preview.teams.length > 1 && (
            <Select
              variant="form"
              label={t("sportsTeams.import.whichTeam")}
              value={pick}
              onChange={(e) => {
                setPick(e.target.value);
                // The clash check depends on which lines are saved.
                if (file) void look(file.text, file.format, e.target.value);
              }}
            >
              <option value="">{t("sportsTeams.import.chooseTeam")}</option>
              {preview.teams.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </Select>
          )}
          <ul className="max-h-96 divide-y divide-line overflow-y-auto rounded-panel border border-line">
            {saving.map((r) => {
              const own = r.line ? (problemsAt.get(r.line) ?? []) : [];
              const clash = own.find((p) => p.code === "name_taken");
              return (
                <li key={r.line ?? `${r.number} ${r.name}`} className="space-y-1 px-3 py-2">
                  <p className="break-words text-callout">
                    <span className="tabular-nums text-muted">#{r.number}</span> {r.name}
                  </p>
                  {own.map((p) => (
                    <p key={p.code} className="text-footnote text-muted">
                      {t(PROBLEMS[p.code as keyof typeof PROBLEMS] ?? PROBLEMS.bad_name, { name: r.name })}
                    </p>
                  ))}
                  {clash && r.line && (
                    <div className="flex flex-wrap items-center gap-2">
                      <TextField
                        size="sm"
                        className="min-w-48 flex-1"
                        aria-label={t("sportsTeams.import.nameFor", { number: r.number })}
                        value={names.get(r.line) ?? r.name}
                        maxLength={200}
                        onChange={(e) => setNames((m) => new Map(m).set(r.line!, e.target.value))}
                      />
                      {clash.suggestion && names.get(r.line) !== clash.suggestion && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setNames((m) => new Map(m).set(r.line!, clash.suggestion!))}
                        >
                          {t("sportsTeams.import.useName", { name: clash.suggestion })}
                        </Button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {skipped.length > 0 && (
            <div className="space-y-1">
              <p className="text-footnote font-medium">
                {t("sportsTeams.import.skipped", { count: formatNumber(skipped.length) })}
              </p>
              <ul className="max-h-32 overflow-y-auto text-footnote text-muted">
                {skipped.map((p) => (
                  <li key={`${p.line}-${p.code}`}>
                    {t("sportsTeams.import.lineProblem", {
                      line: formatNumber(p.line),
                      problem: t(PROBLEMS[p.code as keyof typeof PROBLEMS] ?? PROBLEMS.bad_name, { name: "" }),
                    })}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      <FormMessage error={error} className="mt-2" />
    </Modal>
  );
}
