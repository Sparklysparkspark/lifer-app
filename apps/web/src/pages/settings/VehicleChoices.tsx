import { useTranslation } from "react-i18next";
import { VEHICLE_KINDS, VEHICLE_PRESETS, type VehicleKind, type VehiclePreset } from "@lifer/shared";
import Checkbox from "../../components/Checkbox";
import Select from "../../components/Select";
import { VEHICLE_KIND_NAMES, VEHICLE_PRESET_TEXT } from "../../modes/builtModes";

/** The kinds a person photographs: at least one stays ticked, or nothing would file as a vehicle. */
export function KindChecks({
  kinds,
  onChange,
  disabled,
}: {
  kinds: readonly VehicleKind[];
  onChange: (kinds: VehicleKind[]) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2">
      {VEHICLE_KINDS.map((kind) => {
        const on = kinds.includes(kind);
        return (
          <Checkbox
            key={kind}
            checked={on}
            disabled={disabled || (on && kinds.length === 1)}
            onChange={(checked) => onChange(VEHICLE_KINDS.filter((k) => (k === kind ? checked : kinds.includes(k))))}
            className="min-w-0"
            labelClassName="min-w-0 break-words"
          >
            {t(VEHICLE_KIND_NAMES[kind])}
          </Checkbox>
        );
      })}
    </div>
  );
}

/** How the person shoots, with the chosen preset's one line under it. */
export function PresetSelect({
  preset,
  onChange,
  disabled,
}: {
  preset: VehiclePreset;
  onChange: (preset: VehiclePreset) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-1">
      <Select
        variant="form"
        aria-label={t("settings.vehicles.preset")}
        value={preset}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as VehiclePreset)}
        className="max-w-full"
      >
        {VEHICLE_PRESETS.map((p) => (
          <option key={p} value={p}>
            {t(VEHICLE_PRESET_TEXT[p].name)}
          </option>
        ))}
      </Select>
      <p className="break-words text-subheadline text-muted">{t(VEHICLE_PRESET_TEXT[preset].line)}</p>
    </div>
  );
}
