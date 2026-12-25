import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { VehicleKind, VehiclePreset } from "@lifer/shared";
import { api } from "../../api/client";
import FormMessage from "../../components/FormMessage";
import { useSettings } from "../../hooks/useSettings";
import { errorMessage } from "../../lib/errorMessage";
import { KindChecks, PresetSelect } from "./VehicleChoices";
import { SettingRow, SettingsGroup } from "./shared";

const DEFAULT_KINDS: VehicleKind[] = ["car", "aircraft", "boat", "train"];

// Shown only while Vehicles is on (groups.ts); turning the mode on and off is Settings > Modes.
export default function VehiclesSettings() {
  const { t } = useTranslation();
  const { settings, setLocal } = useSettings();
  const [error, setError] = useState<string | null>(null);
  const kinds = settings?.vehicleKinds ?? DEFAULT_KINDS;
  const preset = settings?.vehiclePreset ?? "spotter";

  async function save(patch: { vehicleKinds?: VehicleKind[]; vehiclePreset?: VehiclePreset }) {
    const before = { vehicleKinds: kinds, vehiclePreset: preset };
    const next = { ...before, ...patch };
    setError(null);
    setLocal(next);
    try {
      await api.put("/settings/vehicles", next);
    } catch (err) {
      setLocal(before);
      setError(errorMessage(err, t("settings.vehicles.saveFailed")));
    }
  }

  return (
    <SettingsGroup title={t("settings.groups.vehicles")}>
      <SettingRow label={t("settings.vehicles.kinds")} description={t("settings.vehicles.kindsDescription")}>
        <div className="mt-2">
          <KindChecks kinds={kinds} onChange={(vehicleKinds) => void save({ vehicleKinds })} />
        </div>
      </SettingRow>
      <SettingRow label={t("settings.vehicles.preset")} description={t("settings.vehicles.presetDescription")}>
        <div className="mt-2">
          <PresetSelect preset={preset} onChange={(vehiclePreset) => void save({ vehiclePreset })} />
        </div>
      </SettingRow>
      {error && (
        <div className="px-panel pb-3">
          <FormMessage error={error} />
        </div>
      )}
    </SettingsGroup>
  );
}
