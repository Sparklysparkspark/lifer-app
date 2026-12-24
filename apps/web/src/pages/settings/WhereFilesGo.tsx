import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  FOLDER_LAYOUT_PRESETS,
  FOLDER_LEVELS,
  MODE_FILING_PRESETS,
  NAMED_LEVELS,
  filingRuleFor,
  folderLayoutPreset,
  type FilingKind,
  type FilingRule,
  type FilingRules,
  type FolderLayoutPreset,
  type Mode,
  type NamedLevel,
  type NamingStyle,
} from "@lifer/shared";
import { api, apiPath } from "../../api/client";
import FormMessage from "../../components/FormMessage";
import InfoTip from "../../components/InfoTip";
import SegmentedControl from "../../components/SegmentedControl";
import Select from "../../components/Select";
import TextField from "../../components/TextField";
import Button from "../../components/Button";
import Checkbox from "../../components/Checkbox";
import { useModes } from "../../hooks/useModes";
import { useSettings } from "../../hooks/useSettings";
import { useStorageVolumes, type StorageVolume } from "../../hooks/useStorageVolumes";
import { errorMessage } from "../../lib/errorMessage";
import { formatBytes } from "../../lib/format";
import { matches } from "../../lib/keymap";
import { pickFolderNative } from "../../lib/pickFolderNative";
import {
  FILING_KIND_ORDER,
  KIND_HINT,
  KIND_LABEL,
  LEVEL_WORD,
  PRESET_LABEL,
  levelLabel,
  useModeExamples,
  whereSegments,
  type RuleBranches,
} from "../../lib/filingRules";
import MatchFolderLayout from "./MatchFolderLayout";
import OrderedChecklist from "./OrderedChecklist";
import PatternLevelEditor, { ExamplePaths, PresetCards } from "./PatternLevelEditor";
import ReorganizeRow from "./ReorganizeRow";
import { SettingRow } from "./shared";

const PRESETS = [...(Object.keys(FOLDER_LAYOUT_PRESETS) as FolderLayoutPreset[]), "custom"] as const;
const PATH_SEP = " › ";
const MODE_LABEL: Record<Mode, string> = {
  wildlife: "library.modes.wildlife",
  vehicles: "library.modes.vehicles",
  general: "library.modes.general",
  sports: "library.modes.sports",
};

/** One row per kind of file: where it goes (the library, one or more drives, or the folder it's
 *  already filed in), its layout, top folder and a live example. Only new imports follow it; existing
 *  files move only with Reorganize. Rows of a list, for a SettingsGroup or a grouped Panel. */
export default function WhereFilesGo({ kinds = FILING_KIND_ORDER }: { kinds?: FilingKind[] }) {
  const { t } = useTranslation();
  const { settings, setLocal } = useSettings();
  const { volumes, loaded } = useStorageVolumes();
  const modes = useModes();
  const [picked, setMode] = useState<Mode>("wildlife");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!settings) return null;
  // Modes with their own rules to edit; Wildlife-only accounts see today's screen.
  const editable = modes.filter((m) => m === "wildlife" || MODE_FILING_PRESETS[m]);
  const mode = editable.includes(picked) ? picked : "wildlife";
  const rules: FilingRules =
    mode === "wildlife"
      ? settings.filingRules
      : (settings.modeFilingRules?.[mode] ?? MODE_FILING_PRESETS[mode]![0].rules);
  const rowKinds = mode === "wildlife" ? kinds : (["edit"] as FilingKind[]);

  async function save(next: FilingRules) {
    setSaving(true);
    setError(null);
    try {
      if (mode === "wildlife") {
        const res = await api.put("/settings/filing-rules", next);
        setLocal({ filingRules: res.filingRules });
      } else {
        const res = await api.put("/settings/filing-rules", { ...next, mode });
        setLocal({ modeFilingRules: { ...settings!.modeFilingRules, [mode]: res.filingRules } });
      }
    } catch (err) {
      setError(errorMessage(err, t("settings.library.saveFailed")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {editable.length > 1 && (
        <div className="px-panel py-2">
          <SegmentedControl
            label={t("filing.modeLabel")}
            value={mode}
            options={editable.map((m) => ({ value: m, label: t(MODE_LABEL[m]) }))}
            onChange={setMode}
          />
        </div>
      )}
      {rowKinds.map((kind) => (
        <KindRow
          key={`${mode}:${kind}`}
          mode={mode}
          kind={kind}
          rules={rules}
          volumes={volumes}
          volumesLoaded={loaded}
          saving={saving}
          onChange={(rule) => {
            const next: FilingRules = { ...rules };
            if (rule) next[kind] = rule;
            else if (kind !== "edit") delete next[kind];
            void save(next);
          }}
        />
      ))}
      {mode !== "wildlife" && (
        <ReorganizeRow
          mode={mode}
          description={t("filing.reorganizeMode", { mode: t(MODE_LABEL[mode]) })}
          confirmMessage={t("filing.reorganizeModeConfirm", { mode: t(MODE_LABEL[mode]) })}
        />
      )}
      {error && (
        <div className="px-panel py-2">
          <FormMessage error={error} />
        </div>
      )}
    </>
  );
}

function KindRow({
  mode,
  kind,
  rules,
  volumes,
  volumesLoaded,
  saving,
  onChange,
}: {
  mode: Mode;
  kind: FilingKind;
  rules: FilingRules;
  volumes: StorageVolume[];
  volumesLoaded: boolean;
  saving: boolean;
  /** null: back to "Same as edits". */
  onChange: (rule: FilingRule | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const own = kind === "edit" || !!rules[kind];
  const rule = filingRuleFor(rules, kind);
  // Custom picked from the menu while the layout is still a preset: shows the list to edit it.
  const [editing, setEditing] = useState(false);
  const example = useExample(own && mode === "wildlife" ? rule : null, kind);

  const drives = rule.volumeIds;
  const where = !own
    ? "same"
    : drives.length > 1
      ? "drives"
      : drives.length === 1
        ? `vol:${drives[0]}`
        : rule.folder
          ? "rule"
          : "library";
  const known = (id: string) => volumes.some((v) => v.id === id);
  // Every chosen drive was removed from Library locations, so files go to the library.
  const goneDrive = own && volumesLoaded && drives.length > 0 && !drives.some(known);

  function chooseWhere(value: string) {
    if (value === "same") return onChange(null);
    if (value === "rule" || value === "drives") return;
    if (value === "choose")
      return void pickFolderNative(rule.folder ?? undefined).then((folder) => {
        if (folder) onChange({ ...rule, volumeIds: [], folder });
      });
    const volumeIds = value.startsWith("vol:") ? [value.slice(4)] : [];
    onChange({ ...rule, volumeIds, folder: null });
  }

  const preset = folderLayoutPreset(rule.layout);
  const custom = preset === "custom" || editing;
  // Fixed and dated folders read from the user's own folders stay in the list to reorder or drop.
  const extras = rule.layout.filter((l) => !(FOLDER_LEVELS as readonly string[]).includes(l));

  return (
    <SettingRow
      label={t(KIND_LABEL[kind])}
      description={t(KIND_HINT[kind])}
      control={
        <Select
          aria-label={t("filing.whereLabel", { kind: t(KIND_LABEL[kind]) })}
          value={where}
          disabled={saving}
          onChange={(e) => chooseWhere(e.target.value)}
          className="max-w-56 truncate"
        >
          {kind !== "edit" && <option value="same">{t("filing.sameAsEdits")}</option>}
          {drives.length > 1 && <option value="drives">{t("filing.where.drives", { count: drives.length })}</option>}
          {drives.length === 1 && !known(drives[0]) && (
            <option value={`vol:${drives[0]}`}>{t("filing.where.unknownDrive")}</option>
          )}
          {rule.folder && drives.length === 0 && (
            <option value="rule">{whereSegments(rule, volumes, t, i18n.language).join(PATH_SEP)}</option>
          )}
          <option value="library">{t("filing.where.library")}</option>
          {volumes.map((v) => (
            <option key={v.id} value={`vol:${v.id}`}>
              {v.label}
            </option>
          ))}
          {window.liferSetup && <option value="choose">{t("filing.where.chooseFolder")}</option>}
        </Select>
      }
    >
      {own && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {mode === "wildlife" && (
              <Select
                label={t("filing.layout")}
                value={custom ? "custom" : preset}
                disabled={saving}
                onChange={(e) => {
                  const value = e.target.value as FolderLayoutPreset | "custom";
                  setEditing(value === "custom");
                  if (value !== "custom") onChange({ ...rule, layout: [...FOLDER_LAYOUT_PRESETS[value]] });
                }}
              >
                {PRESETS.map((p) => (
                  <option key={p} value={p}>
                    {t(PRESET_LABEL[p])}
                  </option>
                ))}
              </Select>
            )}
            <TopFolderField
              key={rule.topFolder ?? ""}
              value={rule.topFolder ?? ""}
              disabled={saving}
              onSave={(topFolder) => onChange({ ...rule, topFolder })}
            />
            <InfoTip
              align="right"
              paragraphs={[t("filing.details"), t("settings.library.folderLayout.detailsMoving")]}
            />
          </div>
          {drives.length > 0 && (volumes.length > 1 || drives.length > 1) && (
            <DrivesPicker rule={rule} kind={kind} volumes={volumes} disabled={saving} onChange={onChange} />
          )}
          {mode !== "wildlife" && <ModeLayout mode={mode} rule={rule} disabled={saving} onChange={onChange} />}
          {mode === "wildlife" && custom && (
            <OrderedChecklist
              id={`folder-level-${kind}`}
              options={[...FOLDER_LEVELS, ...extras]}
              selected={rule.layout}
              disabled={saving}
              minSelected={1}
              onChange={(layout) => onChange({ ...rule, layout })}
              label={(level) => levelLabel(level, t)}
            />
          )}
          {mode === "wildlife" && <NamingPickers rule={rule} disabled={saving} onChange={onChange} />}
          {example && (
            <p className="text-footnote text-muted">
              {t(
                example.sample
                  ? "settings.library.folderLayout.sampleExample"
                  : "settings.library.folderLayout.example",
              )}{" "}
              <span className="font-medium break-words text-ink">
                {[
                  ...whereSegments(rule, volumes, t, i18n.language),
                  ...example.path.split(/[\\/]+/).filter(Boolean),
                ].join(PATH_SEP)}
              </span>
            </p>
          )}
          {goneDrive && <p className="text-footnote text-muted">{t("filing.driveRemoved")}</p>}
        </>
      )}
    </SettingRow>
  );
}

const NAMING_LABEL: Record<NamingStyle | "lifer", string> = {
  lifer: "filing.naming.lifer",
  mine: "filing.naming.mine",
  common: "filing.naming.common",
  numbered: "filing.naming.numbered",
  natgeo: "filing.naming.natgeo",
  scientific: "filing.naming.lifer",
};
// Lifer's own names are already scientific for orders and families; English names exist for bird families.
const NAMING_OPTIONS: Record<NamedLevel, Array<NamingStyle | "lifer">> = {
  group: ["lifer"],
  order: ["lifer", "numbered"],
  family: ["lifer", "common", "numbered", "natgeo"],
  genus: ["lifer"],
  species: ["lifer"],
};

// Offered once Lifer has read the person's folders for that level.
const MINE: NamingStyle[] = ["mine"];

/** How each taxon level in the layout names its folders: Lifer's way, a preset, or the way the
 *  person's own folders do it once Lifer has read them. */
function NamingPickers({
  rule,
  disabled,
  onChange,
}: {
  rule: FilingRule;
  disabled: boolean;
  onChange: (rule: FilingRule) => void;
}) {
  const { t } = useTranslation();
  const levels = NAMED_LEVELS.filter((l) => rule.layout.includes(l));
  const shown = levels.filter((l) => NAMING_OPTIONS[l].length > 1 || rule.naming?.[l]);
  if (shown.length === 0) return null;
  function choose(level: NamedLevel, value: NamingStyle | "lifer") {
    const naming = { ...rule.naming };
    const had = naming[level];
    if (value === "lifer") delete naming[level];
    // The learned pattern and folders stay, so "As my folders do it" can be picked again.
    else naming[level] = { style: value, pattern: had?.pattern ?? null, folders: had?.folders ?? {} };
    onChange({ ...rule, naming });
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      {shown.map((level) => {
        const own = rule.naming?.[level];
        const learned = !!own && (own.pattern != null || Object.keys(own.folders).length > 0);
        const options = [...NAMING_OPTIONS[level], ...(learned ? MINE : [])];
        return (
          <Select
            key={level}
            label={t("filing.naming.label", { taxon: t(LEVEL_WORD[level]) })}
            value={own?.style ?? "lifer"}
            disabled={disabled}
            onChange={(e) => choose(level, e.target.value as NamingStyle | "lifer")}
          >
            {options.map((o) => (
              <option key={o} value={o}>
                {t(NAMING_LABEL[o])}
              </option>
            ))}
          </Select>
        );
      })}
    </div>
  );
}

/** The drives a rule files on, in the order they fill, each with its free space; with two or
 *  more, whether to fill one then the next (and how much to keep free) or copy to every one. */
function DrivesPicker({
  rule,
  kind,
  volumes,
  disabled,
  onChange,
}: {
  rule: FilingRule;
  kind: FilingKind;
  volumes: StorageVolume[];
  disabled: boolean;
  onChange: (rule: FilingRule) => void;
}) {
  const { t } = useTranslation();
  // A drive removed from Library locations stays listed while the rule names it, to untick.
  const options = [...volumes.map((v) => v.id), ...rule.volumeIds.filter((id) => !volumes.some((v) => v.id === id))];
  const byId = new Map(volumes.map((v) => [v.id, v]));
  return (
    <div className="space-y-2">
      <OrderedChecklist
        id={`filing-drives-${kind}`}
        options={options}
        selected={rule.volumeIds}
        disabled={disabled}
        minSelected={1}
        onChange={(volumeIds) => onChange({ ...rule, volumeIds })}
        label={(id) => byId.get(id)?.label ?? t("filing.where.unknownDrive")}
        hint={(id) => {
          const v = byId.get(id);
          if (!v) return null;
          if (!v.connected) return t("filing.drives.notConnected");
          return v.freeBytes != null ? t("filing.drives.free", { size: formatBytes(v.freeBytes) }) : null;
        }}
      />
      {rule.volumeIds.length > 1 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <SegmentedControl
            label={t("filing.drives.modeLabel")}
            value={rule.multiDrive}
            options={[
              { value: "fill", label: t("filing.drives.fill") },
              { value: "mirror", label: t("filing.drives.mirror") },
            ]}
            onChange={(multiDrive) => !disabled && onChange({ ...rule, multiDrive })}
          />
          {rule.multiDrive === "fill" && (
            <KeepFreeField
              key={rule.keepFreeGb}
              value={rule.keepFreeGb}
              disabled={disabled}
              onSave={(keepFreeGb) => onChange({ ...rule, keepFreeGb })}
            />
          )}
        </div>
      )}
      {rule.volumeIds.length > 1 && (
        <p className="text-footnote text-muted">
          {t(rule.multiDrive === "fill" ? "filing.drives.fillHint" : "filing.drives.mirrorHint")}
        </p>
      )}
    </div>
  );
}

/** How many GB "Fill one, then the next" leaves free on each drive, saved when left. */
function KeepFreeField({
  value,
  disabled,
  onSave,
}: {
  value: number;
  disabled: boolean;
  onSave: (gb: number) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(String(value));
  function save() {
    const gb = Number(text);
    if (Number.isFinite(gb) && gb >= 0 && gb <= 100_000 && gb !== value) onSave(gb);
    else setText(String(value));
  }
  return (
    <label className="flex items-center gap-1.5 text-footnote whitespace-nowrap text-muted">
      {t("filing.drives.keepFree")}
      <TextField
        size="sm"
        className="max-w-20"
        type="number"
        inputMode="numeric"
        min={0}
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => matches(e, "confirm") && e.currentTarget.blur()}
      />
      {t("filing.drives.gb")}
    </label>
  );
}

/** The rule's top folder, saved when the field is left or Enter is pressed. Keyed by the saved
 *  value, so a save elsewhere resets it. */
function TopFolderField({
  value,
  disabled,
  onSave,
}: {
  value: string;
  disabled: boolean;
  onSave: (topFolder: string | null) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(value);
  return (
    <label className="flex items-center gap-1.5 text-footnote whitespace-nowrap text-muted">
      {t("filing.topFolder")}
      <TextField
        size="sm"
        className="w-36"
        value={text}
        maxLength={120}
        placeholder={t("filing.topFolderNone")}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text.trim() !== value && onSave(text.trim() || null)}
        onKeyDown={(e) => matches(e, "confirm") && e.currentTarget.blur()}
      />
    </label>
  );
}

/** Where `rule` would file a recent file of this kind, refreshed as the rule changes. */
function useExample(rule: FilingRule | null, kind: FilingKind) {
  const [example, setExample] = useState<{ path: string; sample: boolean } | null>(null);
  const layout = rule?.layout.join(",") ?? "";
  const topFolder = rule?.topFolder ?? "";
  const subfolder = rule ? String(rule.subfolder) : "";
  // The example reads the saved naming, so it refreshes when a level's style changes.
  const naming = JSON.stringify(Object.entries(rule?.naming ?? {}).map(([l, n]) => [l, n?.style]));
  useEffect(() => {
    if (!layout) return;
    let live = true;
    api
      .get(
        apiPath(
          "/settings/folder-layout/example",
          {},
          { layout, kind, subfolder: subfolder as "true" | "false", ...(topFolder ? { topFolder } : {}) },
        ),
      )
      .then((res) => live && setExample(res))
      .catch(() => live && setExample(null));
    return () => {
      live = false;
    };
  }, [layout, kind, topFolder, subfolder, naming]);
  return layout ? example : null;
}

const sameLayout = (a: FilingRule, b: FilingRule) =>
  JSON.stringify([a.layout, a.branches ?? null]) === JSON.stringify([b.layout, b.branches ?? null]);
const BRANCH_ORDER = ["event", "trip", "other"] as const;
const SECTION_LABEL = {
  event: "filing.pattern.when.event",
  trip: "filing.pattern.when.trip",
  other: "filing.pattern.when.other",
} as const;

/** A mode's layout: ready-made presets as cards, your own pattern, or one read from a folder you
 *  already keep. Only new imports follow it; Reorganize applies it to files Lifer already filed. */
function ModeLayout({
  mode,
  rule,
  disabled,
  onChange,
}: {
  mode: Mode;
  rule: FilingRule;
  disabled: boolean;
  onChange: (rule: FilingRule) => void;
}) {
  const { t } = useTranslation();
  const presets = MODE_FILING_PRESETS[mode] ?? [];
  const activeId = presets.find((p) => sameLayout(p.rules.edit, rule))?.id ?? null;
  const [editing, setEditing] = useState(false);
  const custom = activeId === null || editing;
  const examples = useModeExamples(mode, rule);
  const branched = !!rule.branches?.length;

  function apply(next: { layout: string[]; branches?: RuleBranches }) {
    const { branches: _drop, ...rest } = rule;
    onChange({ ...rest, layout: next.layout, ...(next.branches ? { branches: next.branches } : {}) });
  }
  function setLevels(when: "event" | "trip" | "other" | null, levels: string[]) {
    if (!rule.branches || when === null) return apply({ layout: levels });
    const branches = rule.branches.map((b) => (b.when === when ? { ...b, levels } : b));
    apply({ layout: when === "other" ? levels : rule.layout, branches });
  }
  function setBranched(on: boolean) {
    if (!on) return apply({ layout: rule.branches?.find((b) => b.when === "other")?.levels ?? rule.layout });
    apply({
      layout: rule.layout,
      branches: BRANCH_ORDER.map((when) => ({ when, levels: rule.layout })),
    });
  }

  return (
    <div className="space-y-3">
      <PresetCards
        mode={mode}
        activeId={custom ? null : activeId}
        disabled={disabled}
        onPick={(r) => {
          setEditing(false);
          apply(r);
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" disabled={disabled || custom} onClick={() => setEditing(true)}>
          {t("filing.pattern.custom")}
        </Button>
        <MatchFolderLayout mode={mode} disabled={disabled} onChoosePreset={apply} />
      </div>
      {custom && (
        <div className="space-y-3">
          <Checkbox checked={branched} disabled={disabled} onChange={setBranched}>
            {t("filing.pattern.branched")}
          </Checkbox>
          {(branched ? BRANCH_ORDER : ([null] as const)).map((when) => {
            const levels = when ? (rule.branches?.find((b) => b.when === when)?.levels ?? rule.layout) : rule.layout;
            return (
              <div key={when ?? "all"} className="space-y-1">
                {when && <h4 className="text-callout font-semibold text-ink">{t(SECTION_LABEL[when])}</h4>}
                <PatternLevelEditor
                  id={`pattern-${mode}-${when ?? "all"}`}
                  levels={levels}
                  disabled={disabled}
                  onChange={(next) => setLevels(when, next)}
                />
              </div>
            );
          })}
        </div>
      )}
      <ExamplePaths examples={examples} branched={branched} />
    </div>
  );
}
