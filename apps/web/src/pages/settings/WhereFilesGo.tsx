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
import Select from "../../components/Select";
import TextField from "../../components/TextField";
import { useSettings } from "../../hooks/useSettings";
import { useStorageVolumes, type StorageVolume } from "../../hooks/useStorageVolumes";
import { errorMessage } from "../../lib/errorMessage";
import { matches } from "../../lib/keymap";
import { FILING_KIND_ORDER, levelLabel, whereSegments } from "../../lib/filingRules";
import OrderedChecklist from "./OrderedChecklist";
import { SettingRow } from "./shared";

const PRESETS = [...(Object.keys(FOLDER_LAYOUT_PRESETS) as FolderLayoutPreset[]), "custom"] as const;
const PATH_SEP = " › ";

/** One row per kind of file: where it goes (the library, a drive, or the folder it's already
 *  filed in), its layout, top folder and a live example. Only new imports follow it; existing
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
  const { t } = useTranslation();
  const own = kind === "edit" || !!rules[kind];
  const rule = filingRuleFor(rules, kind);
  // Custom picked from the menu while the layout is still a preset: shows the list to edit it.
  const [editing, setEditing] = useState(false);
  const example = useExample(own ? rule : null, kind);

  const where = !own ? "same" : rule.folder ? "rule" : rule.volumeId ? `vol:${rule.volumeId}` : "library";
  const goneDrive = own && volumesLoaded && !!rule.volumeId && !volumes.some((v) => v.id === rule.volumeId);

  function chooseWhere(value: string) {
    if (value === "same") return onChange(null);
    if (value === "rule") return;
    const volumeId = value.startsWith("vol:") ? value.slice(4) : null;
    onChange({ ...rule, volumeId, folder: null });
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
          {rule.folder && <option value="rule">{whereSegments(rule, volumes, t).join(PATH_SEP)}</option>}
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
                {[...whereSegments(rule, volumes, t), ...example.path.split(/[\\/]+/).filter(Boolean)].join(PATH_SEP)}
              </span>
            </p>
          )}
          {goneDrive && <p className="text-footnote text-muted">{t("filing.driveRemoved")}</p>}
        </>
      )}
    </SettingRow>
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
