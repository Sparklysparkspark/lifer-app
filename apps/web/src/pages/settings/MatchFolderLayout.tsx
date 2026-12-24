import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Mode } from "@lifer/shared";
import { api, apiPath, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import Checkbox from "../../components/Checkbox";
import EmptyState from "../../components/EmptyState";
import FolderPath from "../../components/FolderPath";
import { FolderBrowser } from "../../components/FolderPicker";
import FormMessage from "../../components/FormMessage";
import InlineSpinner from "../../components/InlineSpinner";
import Select from "../../components/Select";
import SidePanel from "../../components/SidePanel";
import { refreshSettings } from "../../hooks/useSettings";
import { errorMessage } from "../../lib/errorMessage";
import {
  BROWSE,
  chooseFolder,
  matchedRule,
  useModeExamples,
  type BranchWhen,
  type MatchKind,
} from "../../lib/filingRules";
import { ExamplePaths, PresetCards } from "./PatternLevelEditor";

type Match = ApiResponse<"/library/layout-match/{id}">;
type Proposal = NonNullable<Match["proposal"]>;
type Branch = Proposal["branches"][number];
type Part = "rule" | "trips" | "import";

const KINDS: MatchKind[] = ["event", "trip", "date", "leave"];
const KIND_LABEL: Record<MatchKind, string> = {
  event: "filing.match.kind.event",
  trip: "filing.match.kind.trip",
  date: "filing.match.kind.date",
  leave: "filing.match.kind.leave",
};
const PART_LABEL: Record<Part, string> = {
  rule: "filing.match.undo.rule",
  trips: "filing.match.undo.trips",
  import: "filing.match.undo.import",
};
const POLL_MS = 1000;
// A category word is unique per proposal; the unnamed branch is the one without.
const keyOf = (b: Branch) => b.category ?? "";

/** "Match a folder I already have": pick a folder (never typed), Lifer reads its folder names in
 *  the background and proposes the layout, and nothing is saved until the user confirms. Each part
 *  of what was saved (rule, trips, import) has its own Undo. */
export default function MatchFolderLayout({
  mode,
  disabled,
  onChoosePreset,
}: {
  mode: Mode;
  disabled?: boolean;
  /** The presets offered when no pattern is found. */
  onChoosePreset: (rules: { layout: string[]; branches?: { when: BranchWhen; levels: string[] }[] }) => void;
}) {
  const { t } = useTranslation();
  const [browsing, setBrowsing] = useState(false);
  const [match, setMatch] = useState<Match | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<{
    id: string;
    parts: Part[];
    undone: Part[];
    tripsCreated: number;
    tripsSkipped: number;
  } | null>(null);

  // Reads names in the background; the window stays usable while this polls.
  useEffect(() => {
    if (!match?.running) return;
    const timer = setTimeout(() => {
      api
        .get(apiPath("/library/layout-match/{id}", { id: match.id }))
        .then((next) => {
          setMatch(next);
          if (!next.running && !next.error) setOpen(true);
        })
        .catch((err) => {
          setMatch(null);
          setError(errorMessage(err, t("filing.match.readFailed")));
        });
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [match, t]);

  async function start(folder: string) {
    setStarting(true);
    setError(null);
    setSaved(null);
    try {
      const res = await api.post("/library/layout-match", { path: folder });
      setMatch(res);
      if (!res.running && !res.error) setOpen(true);
    } catch (err) {
      setError(errorMessage(err, t("filing.match.readFailed")));
    } finally {
      setStarting(false);
    }
  }

  async function pick() {
    const folder = await chooseFolder();
    if (folder === BROWSE) setBrowsing(true);
    else if (folder) void start(folder);
  }

  async function undo(part: Part) {
    if (!saved) return;
    try {
      await api.post(apiPath("/library/layout-match/{id}/undo", { id: saved.id }), { part });
      setSaved({ ...saved, undone: [...saved.undone, part] });
      if (part === "rule") await refreshSettings();
    } catch (err) {
      setError(errorMessage(err, t("filing.match.undoFailed")));
    }
  }

  const proposal = match?.proposal;
  const reading = !!match?.running;
  return (
    <div className="space-y-2">
      {!reading && (
        <Button variant="secondary" size="sm" disabled={disabled || starting} onClick={() => void pick()}>
          {t("filing.match.button")}
        </Button>
      )}
      {browsing && (
        <FolderBrowser
          onChoose={(folder) => {
            setBrowsing(false);
            void start(folder);
          }}
          onCancel={() => setBrowsing(false)}
        />
      )}
      {reading && (
        <p role="status" className="flex items-center gap-2 text-callout text-muted">
          <InlineSpinner size="sm" />
          {t("filing.match.reading")}
        </p>
      )}
      {match?.error && !reading && <FormMessage error={match.error} />}
      {error && <FormMessage error={error} />}
      {saved && (
        <div className="space-y-1" role="status">
          <p className="text-callout text-ink">{t("filing.match.saved")}</p>
          <ul className="space-y-1">
            {saved.parts.map((part) => (
              <li key={part} className="flex flex-wrap items-center gap-2 text-footnote text-muted">
                <span>
                  {part === "trips"
                    ? t("filing.match.savedTrips", { count: saved.tripsCreated, skipped: saved.tripsSkipped })
                    : t(part === "rule" ? "filing.match.savedRule" : "filing.match.savedImport")}
                </span>
                {saved.undone.includes(part) ? (
                  <span>{t("filing.match.undone")}</span>
                ) : (
                  <Button variant="link" size="sm" onClick={() => void undo(part)}>
                    {t(PART_LABEL[part])}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {open && match && proposal && (
        <ProposalPanel
          mode={mode}
          match={match}
          proposal={proposal}
          onClose={() => setOpen(false)}
          onChoosePreset={(rules) => {
            setOpen(false);
            onChoosePreset(rules);
          }}
          onSaved={(parts, res) => {
            setOpen(false);
            setSaved({ id: match.id, parts, undone: [], ...res });
            void refreshSettings();
          }}
        />
      )}
    </div>
  );
}

function ProposalPanel({
  mode,
  match,
  proposal,
  onClose,
  onChoosePreset,
  onSaved,
}: {
  mode: Mode;
  match: Match;
  proposal: Proposal;
  onClose: () => void;
  onChoosePreset: (rules: { layout: string[]; branches?: { when: BranchWhen; levels: string[] }[] }) => void;
  onSaved: (parts: Part[], counts: { tripsCreated: number; tripsSkipped: number }) => void;
}) {
  const { t } = useTranslation();
  const [kinds, setKinds] = useState<Record<string, MatchKind>>({});
  const [makeTrips, setMakeTrips] = useState(false);
  const [importInPlace, setImportInPlace] = useState(false);
  const [showMisfits, setShowMisfits] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kindOf = (b: Branch): MatchKind => kinds[keyOf(b)] ?? b.kind;

  const rule = matchedRule(proposal.branches, kinds, keyOf);
  const examples = useModeExamples(mode, rule);
  const whens = proposal.branches.flatMap((b) =>
    kindOf(b) === "leave" ? [] : [kindOf(b) === "date" ? "other" : kindOf(b)],
  );
  const clash = new Set(whens).size < whens.length;
  const canConfirm = !!rule && !clash;
  const named = proposal.branches.reduce((n, b) => n + (["date", "leave"].includes(kindOf(b)) ? 0 : b.named.length), 0);

  async function confirm() {
    setSaving(true);
    setError(null);
    try {
      const res = await api.post(apiPath("/library/layout-match/{id}/apply", { id: match.id }), {
        mode,
        branches: proposal.branches.map((b) => ({ category: b.category, kind: kindOf(b) })),
        makeTrips,
        importInPlace,
      });
      onSaved(
        [
          "rule",
          ...(res.tripsCreated > 0 ? (["trips"] as const) : []),
          ...(res.importQueued ? (["import"] as const) : []),
        ],
        res,
      );
    } catch (err) {
      setError(errorMessage(err, t("filing.match.applyFailed")));
    } finally {
      setSaving(false);
    }
  }

  const noPattern = !proposal.found;
  return (
    <SidePanel
      open
      onClose={onClose}
      title={t(noPattern ? "filing.match.noPatternTitle" : "filing.match.title")}
      description={<FolderPath path={match.folder} />}
      footer={
        noPattern ? (
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t("common.close")}
          </Button>
        ) : (
          <>
            <Button variant="secondary" size="sm" onClick={onClose} disabled={saving}>
              {t("common.cancel")}
            </Button>
            <Button size="sm" onClick={() => void confirm()} loading={saving} disabled={!canConfirm}>
              {t("filing.match.confirm")}
            </Button>
          </>
        )
      }
    >
      {noPattern ? (
        <div className="space-y-4">
          <EmptyState
            compact
            title={t("filing.match.noPattern")}
            description={t("filing.match.noPatternSaw", {
              counts: new Intl.ListFormat(undefined, { type: "conjunction" }).format(
                proposal.foldersPerLevel.map((n) => t("filing.match.foldersAtLevel", { count: n })),
              ),
            })}
          />
          <p className="text-callout text-ink">{t("filing.match.orPickPreset")}</p>
          <PresetCards mode={mode} activeId={null} onPick={onChoosePreset} />
        </div>
      ) : (
        <div className="space-y-5">
          {proposal.sampled && <p className="text-footnote text-muted">{t("filing.match.sampled")}</p>}
          {proposal.branches.map((b) => {
            const id = keyOf(b);
            const level = b.levels[0];
            const misfits = b.levels.flatMap((l) => l.misfits);
            return (
              <section key={id} className="space-y-2" aria-label={b.category ?? t("filing.match.everythingElse")}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="min-w-0 text-headline font-semibold break-words text-ink">
                    {b.category ?? t("filing.match.everythingElse")}
                  </h3>
                  <Select
                    aria-label={t("filing.match.kindFor", { name: b.category ?? t("filing.match.everythingElse") })}
                    value={kindOf(b)}
                    onChange={(e) => setKinds({ ...kinds, [id]: e.target.value as MatchKind })}
                  >
                    {KINDS.map((k) => (
                      <option key={k} value={k}>
                        {t(KIND_LABEL[k])}
                      </option>
                    ))}
                  </Select>
                </div>
                {kindOf(b) !== "leave" && level && (
                  <>
                    <p className="text-footnote text-muted">
                      {t("filing.match.pattern", { pattern: level.template })}
                      {" · "}
                      {t("filing.match.fit", { fit: level.fit, total: level.total })}
                    </p>
                    {misfits.length > 0 && (
                      <div>
                        <Button variant="link" size="sm" onClick={() => setShowMisfits(showMisfits === id ? null : id)}>
                          {t(showMisfits === id ? "filing.match.hideMisfits" : "filing.match.showMisfits", {
                            count: misfits.length,
                          })}
                        </Button>
                        {showMisfits === id && (
                          <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-footnote break-words text-muted">
                            {misfits.map((m) => (
                              <li key={m}>{m}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </>
                )}
              </section>
            );
          })}
          {clash && <FormMessage error={t("filing.match.clash")} />}
          {proposal.leftAlone.length > 0 && (
            <p className="text-footnote text-muted">
              {t("filing.match.leftAlone", { count: proposal.leftAlone.length })}{" "}
              <span className="break-words">{proposal.leftAlone.slice(0, 8).join(", ")}</span>
            </p>
          )}
          <div className="space-y-1">
            <h3 className="text-callout font-semibold text-ink">{t("filing.match.examples")}</h3>
            {rule ? (
              <ExamplePaths examples={examples} branched />
            ) : (
              <p className="text-footnote text-muted">{t("filing.match.nothingKept")}</p>
            )}
          </div>
          <div className="space-y-2">
            <Checkbox
              checked={makeTrips}
              onChange={setMakeTrips}
              disabled={named === 0}
              description={t("filing.match.makeTripsHint", { count: named })}
            >
              {t("filing.match.makeTrips")}
            </Checkbox>
            <Checkbox checked={importInPlace} onChange={setImportInPlace} description={t("filing.match.importHint")}>
              {t("filing.match.import")}
            </Checkbox>
          </div>
          <p className="text-footnote text-muted">{t("filing.match.neverWritten")}</p>
          {error && <FormMessage error={error} />}
        </div>
      )}
    </SidePanel>
  );
}
