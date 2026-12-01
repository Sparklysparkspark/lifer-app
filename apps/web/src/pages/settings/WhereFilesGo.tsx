import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  FOLDER_LAYOUT_PRESETS,
  FOLDER_LEVELS,
  filingRuleFor,
  folderLayoutPreset,
  type FilingKind,
  type FilingRule,
  type FilingRules,
  type FolderLayoutPreset,
} from "@lifer/shared";
import { api, apiPath } from "../../api/client";
import FormMessage from "../../components/FormMessage";
import InfoTip from "../../components/InfoTip";
import SegmentedControl from "../../components/SegmentedControl";
import Select from "../../components/Select";
import TextField from "../../components/TextField";
import { useSettings } from "../../hooks/useSettings";
import { useStorageVolumes, type StorageVolume } from "../../hooks/useStorageVolumes";
import { errorMessage } from "../../lib/errorMessage";
import { formatBytes } from "../../lib/format";
import { matches } from "../../lib/keymap";
import { FILING_KIND_ORDER, levelLabel, whereSegments } from "../../lib/filingRules";
import OrderedChecklist from "./OrderedChecklist";
import { SettingRow } from "./shared";

const PRESETS = [...(Object.keys(FOLDER_LAYOUT_PRESETS) as FolderLayoutPreset[]), "custom"] as const;
const PATH_SEP = " › ";

/** One row per kind of file: where it goes (the library, one or more drives, or the folder it's
 *  already filed in), its layout, top folder and a live example. Only new imports follow it; existing
 *  files move only with Reorganize. Rows of a list, for a SettingsGroup or a grouped Panel. */
export default function WhereFilesGo({ kinds = FILING_KIND_ORDER }: { kinds?: FilingKind[] }) {
  const { t } = useTranslation();
  const { settings, setLocal } = useSettings();
  const { volumes, loaded } = useStorageVolumes();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!settings) return null;
  const rules = settings.filingRules;

  async function save(next: FilingRules) {
    setSaving(true);
    setError(null);
    try {
      const res = await api.put("/settings/filing-rules", next);
      setLocal({ filingRules: res.filingRules });
    } catch (err) {
      setError(errorMessage(err, t("settings.library.saveFailed")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {kinds.map((kind) => (
        <KindRow
          key={kind}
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
      {error && (
        <div className="px-panel py-2">
          <FormMessage error={error} />
        </div>
      )}
    </>
  );
}

function KindRow({
  kind,
  rules,
  volumes,
  volumesLoaded,
  saving,
  onChange,
}: {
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
  const example = useExample(own ? rule : null, kind);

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
    const volumeIds = value.startsWith("vol:") ? [value.slice(4)] : [];
    onChange({ ...rule, volumeIds, folder: null });
  }

  const preset = folderLayoutPreset(rule.layout);
  const custom = preset === "custom" || editing;
  // Fixed and dated folders read from the user's own folders stay in the list to reorder or drop.
  const extras = rule.layout.filter((l) => !(FOLDER_LEVELS as readonly string[]).includes(l));

  return (
    <SettingRow
      label={t(`filing.kinds.${kind}`)}
      description={t(`filing.kindHints.${kind}`)}
      control={
        <Select
          aria-label={t("filing.whereLabel", { kind: t(`filing.kinds.${kind}`) })}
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
        </Select>
      }
    >
      {own && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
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
                  {t(`settings.library.folderLayout.presets.${p}`)}
                </option>
              ))}
            </Select>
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
          {custom && (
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
  }, [layout, kind, topFolder, subfolder]);
  return layout ? example : null;
}
