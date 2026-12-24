import { useTranslation } from "react-i18next";
import type { Mode } from "@lifer/shared";
import { ICONS } from "../../components/AppSidebar";
import Button from "../../components/Button";
import Checkbox from "../../components/Checkbox";
import FormMessage from "../../components/FormMessage";
import Panel from "../../components/Panel";

/** The modes a first run offers, in the order shown. */
export const FIRST_RUN_MODES = ["wildlife", "general"] as const;

const NAME = { wildlife: "library.modes.wildlife", general: "library.modes.general" } as const;
const LINE = { wildlife: "onboarding.modes.wildlife", general: "onboarding.modes.general" } as const;

/** Beaver's first question: one card per mode, nothing ticked until the person ticks it. */
export default function ModesStep({
  picked,
  onToggle,
  onContinue,
  saving,
  error,
}: {
  picked: ReadonlySet<Mode>;
  onToggle: (mode: Mode) => void;
  onContinue: () => void;
  saving: boolean;
  error: string | null;
}) {
  const { t } = useTranslation();
  return (
    <section className="mt-8 space-y-section" aria-labelledby="onboarding-title">
      <div>
        <h1 id="onboarding-title" className="text-large-title font-bold text-ink">
          {t("onboarding.modes.title")}
        </h1>
        <p className="mt-2 max-w-2xl text-title-3 text-muted">{t("onboarding.modes.description")}</p>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2">
        {FIRST_RUN_MODES.map((mode) => (
          <li key={mode}>
            <Panel
              className={`flex h-full items-start gap-3 ${picked.has(mode) ? "border-accent" : ""}`}
              data-mode={mode}
            >
              <svg
                viewBox="0 0 24 24"
                className="mt-0.5 size-6 shrink-0 text-accent"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d={ICONS[mode]} />
              </svg>
              <Checkbox
                checked={picked.has(mode)}
                onChange={() => onToggle(mode)}
                disabled={saving}
                description={t(LINE[mode])}
                className="min-w-0"
              >
                {t(NAME[mode])}
              </Checkbox>
            </Panel>
          </li>
        ))}
      </ul>
      <FormMessage error={error} />
      <div className="flex justify-end">
        <Button size="lg" disabled={picked.size === 0} loading={saving} onClick={onContinue}>
          {t("onboarding.continue")}
        </Button>
      </div>
    </section>
  );
}
