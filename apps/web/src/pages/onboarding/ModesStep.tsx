import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BUILT_MODES, type Mode } from "@lifer/shared";
import { ICONS } from "../../components/AppSidebar";
import Button from "../../components/Button";
import Checkbox from "../../components/Checkbox";
import FormMessage from "../../components/FormMessage";
import Panel from "../../components/Panel";
import { modeText } from "../../modes/builtModes";
import { bringOver, bringOverAvailable } from "../../lib/bringOver";
import { errorMessage } from "../../lib/errorMessage";

/** Beaver's first question: one card per mode, nothing ticked until the person ticks it. A library
 *  brought over from Lifer opens with its modes ticked and asks only about others. */
export default function ModesStep({
  picked,
  onToggle,
  onContinue,
  saving,
  error,
  broughtOver = false,
}: {
  picked: ReadonlySet<Mode>;
  onToggle: (mode: Mode) => void;
  onContinue: () => void;
  saving: boolean;
  error: string | null;
  broughtOver?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <section className="mt-8 space-y-section" aria-labelledby="onboarding-title">
      <div>
        <h1 id="onboarding-title" className="text-large-title font-bold text-ink">
          {t("onboarding.modes.title")}
        </h1>
        <p className="mt-2 max-w-2xl text-title-3 text-muted">
          {t(broughtOver ? "onboarding.modes.broughtOver" : "onboarding.modes.description")}
        </p>
        {!broughtOver && bringOverAvailable() && <BringOverLine />}
      </div>
      <ul className="grid gap-3 sm:grid-cols-2">
        {BUILT_MODES.map((mode) => (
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
                description={t(modeText(mode).firstRun)}
                className="min-w-0"
              >
                {t(modeText(mode).name)}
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

// Beaver started on an empty library while Lifer's is on this computer: one quiet offer. The copy
// runs in the background while the first run carries on; the window opens the library when done.
function BringOverLine() {
  const { t } = useTranslation();
  const [offer, setOffer] = useState(false);
  const [state, setState] = useState<"idle" | "starting" | "started">("idle");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([bringOver.find(), bringOver.status()])
      .then(([found, status]) => setOffer(!!found && !found.blocked && status.phase === "idle"))
      .catch(() => setOffer(false));
  }, []);
  if (!offer) return null;

  async function start() {
    setState("starting");
    setError(null);
    try {
      await bringOver.start();
      setState("started");
    } catch (err) {
      setError(errorMessage(err, t("settings.library.bringOver.startFailed")));
      setState("idle");
    }
  }

  return (
    <div className="mt-3 text-callout text-muted">
      {state === "started" ? (
        <p role="status">{t("onboarding.modes.bringingOver")}</p>
      ) : (
        <p>
          {t("onboarding.modes.lifer")}{" "}
          <Button variant="link" size="sm" loading={state === "starting"} onClick={() => void start()}>
            {t("onboarding.modes.bringOver")}
          </Button>
        </p>
      )}
      <FormMessage error={error} />
    </div>
  );
}
