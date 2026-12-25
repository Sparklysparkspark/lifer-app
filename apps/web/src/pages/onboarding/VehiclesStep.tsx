import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { VehicleKind, VehiclePreset } from "@lifer/shared";
import { api } from "../../api/client";
import Button from "../../components/Button";
import FormMessage from "../../components/FormMessage";
import Panel from "../../components/Panel";
import { useSettings } from "../../hooks/useSettings";
import { errorMessage } from "../../lib/errorMessage";
import { KindChecks, PresetSelect } from "../settings/VehicleChoices";

const DEFAULT_KINDS: VehicleKind[] = ["car", "aircraft", "boat", "train"];

/** First run, when Vehicles is ticked: what kinds and how the person shoots. Skip keeps the defaults. */
export default function VehiclesStep({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const { settings, setLocal } = useSettings();
  const [kinds, setKinds] = useState<VehicleKind[]>(settings?.vehicleKinds ?? DEFAULT_KINDS);
  const [preset, setPreset] = useState<VehiclePreset>(settings?.vehiclePreset ?? "spotter");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const res = await api.put("/settings/vehicles", { vehicleKinds: kinds, vehiclePreset: preset });
      setLocal(res);
      onDone();
    } catch (err) {
      setError(errorMessage(err, t("settings.vehicles.saveFailed")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mt-8 space-y-section" aria-labelledby="onboarding-title">
      <div>
        <h1 id="onboarding-title" className="text-large-title font-bold text-ink">
          {t("onboarding.vehicles.title")}
        </h1>
        <p className="mt-2 max-w-2xl text-title-3 text-muted">{t("onboarding.vehicles.description")}</p>
      </div>
      <Panel data-mode="vehicles" className="max-w-2xl space-y-4">
        <div>
          <h2 className="mb-2 text-headline font-semibold text-ink">{t("settings.vehicles.kinds")}</h2>
          <KindChecks kinds={kinds} onChange={setKinds} disabled={saving} />
        </div>
        <div>
          <h2 className="mb-2 text-headline font-semibold text-ink">{t("settings.vehicles.preset")}</h2>
          <PresetSelect preset={preset} onChange={setPreset} disabled={saving} />
        </div>
      </Panel>
      <FormMessage error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="lg" disabled={saving} onClick={onDone}>
          {t("onboarding.skip")}
        </Button>
        <Button size="lg" loading={saving} onClick={() => void save()}>
          {t("onboarding.continue")}
        </Button>
      </div>
    </section>
  );
}
