import { useTranslation } from "react-i18next";
import { MODE_FILING_PRESETS, filingRuleFor, type Mode } from "@lifer/shared";
import { ICONS } from "../../components/AppSidebar";
import Button from "../../components/Button";
import FolderPath from "../../components/FolderPath";
import Panel from "../../components/Panel";
import { useSettings } from "../../hooks/useSettings";
import { useModeExamples } from "../../lib/filingRules";
import { VEHICLE_PRESET_TEXT, modeText } from "../../modes/builtModes";

function ModeRow({ mode, onChange }: { mode: Mode; onChange: () => void }) {
  const { t } = useTranslation();
  const { settings } = useSettings();
  const rules =
    mode === "wildlife"
      ? settings?.filingRules
      : (settings?.modeFilingRules?.[mode] ?? MODE_FILING_PRESETS[mode]?.[0]?.rules);
  const examples = useModeExamples(mode, rules ? filingRuleFor(rules, "edit") : null);
  const example = examples?.[0]?.path;
  return (
    <li className="flex items-start gap-3 p-panel">
      {/* Each mode's symbol in its own accent (theme.css), whatever the view. */}
      <svg
        data-mode={mode}
        viewBox="0 0 24 24"
        className="mt-0.5 size-6 shrink-0 text-accent"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={ICONS[mode as keyof typeof ICONS]} />
      </svg>
      <div className="min-w-0 flex-1">
        <p className="text-headline font-semibold text-ink">{t(modeText(mode).name)}</p>
        {example && <FolderPath path={example} className="text-callout" />}
        {mode === "vehicles" && settings?.vehiclePreset && (
          <p className="break-words text-callout text-muted">{t(VEHICLE_PRESET_TEXT[settings.vehiclePreset].name)}</p>
        )}
      </div>
      <Button variant="ghost" size="sm" onClick={onChange}>
        {t("onboarding.filing.change")}
      </Button>
    </li>
  );
}

/** The last first-run screen: where each mode files new photos by default. Information only;
 *  Change opens Settings and nothing here is required. */
export default function FilingStep({
  modes,
  onChange,
  onFinish,
}: {
  modes: readonly Mode[];
  onChange: () => void;
  onFinish: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="mt-8 space-y-section" aria-labelledby="onboarding-title">
      <div>
        <h1 id="onboarding-title" className="text-large-title font-bold text-ink">
          {t("onboarding.filing.title")}
        </h1>
        <p className="mt-2 max-w-2xl text-title-3 text-muted">{t("onboarding.filing.description")}</p>
      </div>
      <Panel as="ul" grouped>
        {modes.map((m) => (
          <ModeRow key={m} mode={m} onChange={onChange} />
        ))}
      </Panel>
      <div className="flex justify-end">
        <Button size="lg" onClick={onFinish}>
          {t("onboarding.filing.finish")}
        </Button>
      </div>
    </section>
  );
}
