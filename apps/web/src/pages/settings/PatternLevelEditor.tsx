import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  MODE_FILING_PRESETS,
  isLayoutLevel,
  patternOf,
  tokensAllowedFor,
  tokensIn,
  type Mode,
  type PatternToken,
} from "@lifer/shared";
import Button, { IconButton } from "../../components/Button";
import Select from "../../components/Select";
import TextField from "../../components/TextField";
import { matches } from "../../lib/keymap";
import Panel from "../../components/Panel";
import {
  levelLabel,
  useModeExamples,
  type BranchWhen,
  type ModeExample,
  type RuleBranches,
} from "../../lib/filingRules";

const SEP = " › ";
const NEW_LEVEL = "name:{year}";
const WHEN_LABEL: Record<BranchWhen, string> = {
  event: "filing.pattern.when.event",
  trip: "filing.pattern.when.trip",
  other: "filing.pattern.when.other",
};
const PRESET_NAME: Record<string, [string, string]> = {
  yearAndDate: ["filing.pattern.presets.yearAndDate.name", "filing.pattern.presets.yearAndDate.description"],
  date: ["filing.pattern.presets.date.name", "filing.pattern.presets.date.description"],
  eventsAndTrips: ["filing.pattern.presets.eventsAndTrips.name", "filing.pattern.presets.eventsAndTrips.description"],
  makeAndModel: ["filing.pattern.presets.makeAndModel.name", "filing.pattern.presets.makeAndModel.description"],
  identity: ["filing.pattern.presets.identity.name", "filing.pattern.presets.identity.description"],
  eventAndCar: ["filing.pattern.presets.eventAndCar.name", "filing.pattern.presets.eventAndCar.description"],
  seasonAndEvent: ["filing.pattern.presets.seasonAndEvent.name", "filing.pattern.presets.seasonAndEvent.description"],
};

/** The preview lines for a rule: one example path per branch, from the server. */
export function ExamplePaths({ examples, branched }: { examples: ModeExample[] | null; branched: boolean }) {
  const { t } = useTranslation();
  if (!examples || examples.length === 0) return null;
  return (
    <ul className="space-y-0.5 text-footnote text-muted" aria-label={t("filing.pattern.examples")}>
      {examples.map((e) => (
        <li key={e.when} className="break-words">
          {branched && <span>{t(WHEN_LABEL[e.when])}: </span>}
          <span className="font-medium text-ink">
            {e.path
              .split(/[\\/]+/)
              .filter(Boolean)
              .slice(0, -1)
              .join(SEP)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The mode's presets as cards, each with where a sample photo would go. */
export function PresetCards({
  mode,
  activeId,
  disabled,
  onPick,
}: {
  mode: Mode;
  activeId: string | null;
  disabled?: boolean;
  onPick: (rules: { layout: string[]; branches?: RuleBranches }) => void;
}) {
  const { t } = useTranslation();
  return (
    <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
      {(MODE_FILING_PRESETS[mode] ?? []).map((p) => (
        <PresetCard
          key={p.id}
          mode={mode}
          id={p.id}
          rule={p.rules.edit}
          active={activeId === p.id}
          disabled={disabled}
          label={t("filing.pattern.useLayout")}
          onPick={() => onPick(p.rules.edit)}
        />
      ))}
    </ul>
  );
}

function PresetCard({
  mode,
  id,
  rule,
  active,
  disabled,
  label,
  onPick,
}: {
  mode: Mode;
  id: string;
  rule: { layout: string[]; branches?: RuleBranches };
  active: boolean;
  disabled?: boolean;
  label: string;
  onPick: () => void;
}) {
  const { t } = useTranslation();
  const examples = useModeExamples(mode, rule);
  const [name, description] = PRESET_NAME[id] ?? [id, id];
  return (
    <li>
      <Panel className="flex h-full flex-col gap-2">
        <h4 className="text-callout font-semibold text-ink">{t(name)}</h4>
        <p className="text-footnote text-muted">{t(description)}</p>
        <ExamplePaths examples={examples} branched={!!rule.branches} />
        <Button
          className="mt-auto self-start"
          variant={active ? "ghost" : "secondary"}
          size="sm"
          disabled={disabled || active}
          onClick={onPick}
        >
          {active ? t("filing.pattern.inUse") : label}
        </Button>
      </Panel>
    </li>
  );
}

// Literal keys, so the i18n check sees each one used. Words only: the menu shows what each detail is.
const TOKEN_LABEL: Record<PatternToken, string> = {
  year: "filing.pattern.tokens.year",
  month: "filing.pattern.tokens.month",
  "month name": "filing.pattern.tokens.monthName",
  "month short": "filing.pattern.tokens.monthShort",
  day: "filing.pattern.tokens.day",
  date: "filing.pattern.tokens.date",
  trip: "filing.pattern.tokens.trip",
  event: "filing.pattern.tokens.event",
  "trip or place": "filing.pattern.tokens.tripOrPlace",
  place: "filing.pattern.tokens.place",
  country: "filing.pattern.tokens.country",
  province: "filing.pattern.tokens.province",
  camera: "filing.pattern.tokens.camera",
  kind: "filing.pattern.tokens.kind",
  make: "filing.pattern.tokens.make",
  model: "filing.pattern.tokens.model",
  registration: "filing.pattern.tokens.registration",
  "fleet number": "filing.pattern.tokens.fleetNumber",
  "car number": "filing.pattern.tokens.carNumber",
  "vessel name": "filing.pattern.tokens.vesselName",
  season: "filing.pattern.tokens.season",
  sport: "filing.pattern.tokens.sport",
};

/** One folder level per row, outermost first: the words as written plus details (year, trip...)
 *  picked from a menu, so nobody has to remember the braces. Levels the pattern language can't
 *  write stay as read-only rows that can be moved or removed. */
export default function PatternLevelEditor({
  id,
  mode,
  levels,
  disabled,
  onChange,
}: {
  id: string;
  mode: Mode;
  levels: string[];
  disabled?: boolean;
  onChange: (levels: string[]) => void;
}) {
  const { t } = useTranslation();
  const set = (i: number, level: string) => onChange(levels.map((l, j) => (j === i ? level : l)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...levels];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
  };
  return (
    <div className="space-y-2">
      <ol className="space-y-2">
        {levels.map((level, i) => (
          <li key={`${i}:${level}`} className="flex flex-wrap items-center gap-2">
            {patternOf(level) === null ? (
              <span className="min-w-0 flex-1 text-callout break-words text-ink">{levelLabel(level, t)}</span>
            ) : (
              <LevelField
                label={t("filing.pattern.levelLabel", { n: i + 1 })}
                mode={mode}
                pattern={patternOf(level)!}
                disabled={disabled}
                onCommit={(p) => set(i, `name:${p}`)}
              />
            )}
            <div className="flex items-center gap-0.5">
              <IconButton
                tone="plain"
                disabled={disabled || i === 0}
                onClick={() => move(i, -1)}
                aria-label={t("filing.pattern.moveUp", { n: i + 1 })}
              >
                ↑
              </IconButton>
              <IconButton
                tone="plain"
                disabled={disabled || i === levels.length - 1}
                onClick={() => move(i, 1)}
                aria-label={t("filing.pattern.moveDown", { n: i + 1 })}
              >
                ↓
              </IconButton>
              <Button
                variant="link"
                size="sm"
                disabled={disabled || levels.length <= 1}
                onClick={() => onChange(levels.filter((_, j) => j !== i))}
                aria-label={t("filing.pattern.removeLevel", { n: i + 1 })}
              >
                {t("filing.pattern.remove")}
              </Button>
            </div>
          </li>
        ))}
      </ol>
      <Button
        id={`${id}-add`}
        variant="secondary"
        size="sm"
        disabled={disabled}
        onClick={() => onChange([...levels, NEW_LEVEL])}
      >
        {t("filing.pattern.addLevel")}
      </Button>
    </div>
  );
}

/** A level's words and details; saved when left or on Enter, and only when Lifer can file by it. */
function LevelField({
  label,
  mode,
  pattern,
  disabled,
  onCommit,
}: {
  label: string;
  mode: Mode;
  pattern: string;
  disabled?: boolean;
  onCommit: (pattern: string) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(pattern);
  const tokens = tokensAllowedFor(mode);
  const fits = (p: string) =>
    isLayoutLevel(`name:${p}`) && tokensIn(p).every((tk) => tokens.includes(tk.replace(/\?$/, "") as PatternToken));
  const valid = fits(text);
  function commit(next: string) {
    if (next !== pattern && fits(next)) onCommit(next);
  }
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      <TextField
        size="sm"
        className="min-w-40 flex-1"
        aria-label={label}
        aria-invalid={!valid}
        value={text}
        maxLength={120}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => (valid ? commit(text) : setText(pattern))}
        onKeyDown={(e) => matches(e, "confirm") && e.currentTarget.blur()}
      />
      <Select
        aria-label={t("filing.pattern.addDetailFor", { label })}
        value=""
        disabled={disabled}
        onChange={(e) => {
          const next = `${text}${text && !text.endsWith(" ") ? " " : ""}{${e.target.value}}`;
          setText(next);
          commit(next);
        }}
      >
        <option value="">{t("filing.pattern.addDetail")}</option>
        {tokens.map((token) => (
          <option key={token} value={token}>
            {t(TOKEN_LABEL[token])}
          </option>
        ))}
      </Select>
    </div>
  );
}
