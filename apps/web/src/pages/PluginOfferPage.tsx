// The offer page for a suggested app: what it is, who makes it, and Get. Lifer is only the
// launcher: the main process downloads the publisher's own installer, checks its signatures and
// opens it with the system's installer. Leaving this page never loses anything. Once the app is
// installed (its manifest arrives, or a signed copy sits where the publisher installs it), the
// page offers Open instead. An app with the "licence" capability also takes a licence key here,
// before or after install: an installed app gets it at once over the host protocol; otherwise it
// waits with the desktop shell (lib/appHandoff.ts) and AppInstallWatcher hands it over later.
import { useEffect, useState, type FormEvent } from "react";
import type { LicenceStatus } from "@lifer/shared";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router-dom";
import { AppLogo, useSidebarLayout } from "../components/AppSidebar";
import Button from "../components/Button";
import EmptyState from "../components/EmptyState";
import FormMessage from "../components/FormMessage";
import PageHeader from "../components/PageHeader";
import ProgressBar from "../components/ProgressBar";
import TextField from "../components/TextField";
import { activateLicence, awaitInstall, useHandoffs } from "../lib/appHandoff";
import { appScopeLabel } from "../lib/appScopes";
import { useToast } from "../hooks/useToast";
import { priceKeyFor } from "../lib/cullPrice";
import { openExternal } from "../lib/openExternal";
import { pluginHostAttached, requestFromPlugin } from "../lib/pluginHost";
import { pluginPath, usePlugins } from "../lib/plugins";
import {
  SUGGESTED_APPS,
  setShowSuggestedApps,
  cancelInstall,
  cleanLicenceKey,
  daysLeft,
  detectInstalled,
  grantSuggestedApp,
  installErrorKey,
  installProgress,
  installSuggestedApp,
  installedChannel,
  installerFor,
  isIntelMac,
  liveChannel,
  setInstalledChannel,
  useTargetKey,
  openInstalled,
  useSuggestedApps,
  type InstallProgress,
} from "../lib/suggestedApps";

const POLL_MS = 500;
// A copy installed by the system installer shows up without a reload.
const DETECT_MS = 5_000;
const PRICE_KEYS = {
  gbp: "suggestedApps.cull.priceGbp",
  eur: "suggestedApps.cull.priceEur",
  usd: "suggestedApps.cull.priceUsd",
} as const;
// Why Lifer couldn't hand the key over, in words.
const HOST_FAILURE = {
  closed: "suggestedApps.cull.keyClosed",
  "too-old": "suggestedApps.cull.keyTooOld",
  failed: "suggestedApps.cull.keyOpenFailed",
} as const;
const STEPS = [
  ["downloading", "suggestedApps.stepDownload"],
  ["verifying", "suggestedApps.stepVerify"],
  ["opening", "suggestedApps.stepOpen"],
] as const;

/** The licence line: who it's licensed to, Beta, or the trial's days; null when there's nothing to say. */
function statusText(t: TFunction, s: LicenceStatus): string | null {
  if (s.kind === "trial")
    return s.trialEndsAt && daysLeft(s.trialEndsAt) > 0
      ? t("suggestedApps.cull.trialLeft", { count: daysLeft(s.trialEndsAt) })
      : t("suggestedApps.cull.trialEnded");
  if (s.kind === "beta") return t("suggestedApps.cull.beta");
  if (!s.licensed) return null;
  return s.name ? t("suggestedApps.cull.licensedTo", { licensee: s.name }) : t("suggestedApps.cull.licensed");
}

// Alt text for the offer's screenshots, in the order its data lists them.
const CULL_SHOT_ALTS = ["suggestedApps.cull.shotLoupe", "suggestedApps.cull.shotScenes"] as const;

function Screenshot({ src, alt, eager }: { src: string; alt: string; eager?: boolean }) {
  return (
    <img
      src={src}
      alt={alt}
      width={1600}
      height={1000}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      className="rise-in h-auto w-full min-w-0 rounded-panel border border-line shadow-xl [animation-delay:120ms]"
    />
  );
}

export default function PluginOfferPage() {
  const { id = "" } = useParams();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const sidebarLayout = useSidebarLayout();
  const target = useTargetKey();
  const offered = useSuggestedApps().find((a) => a.id === id);
  const manifest = usePlugins()?.find((p) => p.id === id);
  // Suggestions hide an installed app, but this page stays to offer Open.
  const app = offered ?? (manifest ? SUGGESTED_APPS.find((a) => a.id === id) : undefined);
  const [installing, setInstalling] = useState(false);
  const [opened, setOpened] = useState(false);
  const [progress, setProgress] = useState<InstallProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [standalone, setStandalone] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [keyHint, setKeyHint] = useState(false);
  // A checked key waiting for the app to be installed, kept by the desktop shell.
  const waitingKey = useHandoffs()[id]?.key ?? null;
  const [activating, setActivating] = useState(false);
  const [licenceError, setLicenceError] = useState<string | null>(null);
  const [activated, setActivated] = useState<string | null>(null);
  const [status, setStatus] = useState<LicenceStatus | null>(null);
  const [channel, setChannel] = useState(() => installedChannel(id));

  useEffect(() => {
    if (!installing) return;
    let live = true;
    const timer = window.setInterval(() => {
      installProgress(id)
        .then((p) => live && setProgress(p))
        .catch(() => undefined);
    }, POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [installing, id]);

  const known = app !== undefined;
  useEffect(() => {
    if (!known || manifest || installing) return;
    let live = true;
    const look = () =>
      detectInstalled(id)
        .then((path) => live && setStandalone(path))
        .catch(() => undefined);
    void look();
    const timer = window.setInterval(look, DETECT_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [known, manifest, installing, id]);

  const licensable = app?.capabilities?.includes("licence") === true;

  // The app is installed: hand it the key now and show how that went.
  async function activate(licenceKey: string) {
    if (!app) return;
    setActivating(true);
    const result = await activateLicence(app.id, licenceKey);
    setActivating(false);
    if (result.ok) {
      setKey("");
      setActivated(result.name);
      setStatus({ licensed: true, name: result.name });
    } else if ("message" in result) {
      // The app's own words; on limit-reached it stays open to free a computer.
      setLicenceError(result.message);
    } else {
      setLicenceError(t(HOST_FAILURE[result.host], { name: app.name }));
    }
  }

  // Ask a running app for its licence; never start it just to ask.
  useEffect(() => {
    if (!licensable || !pluginHostAttached(id)) return;
    let live = true;
    requestFromPlugin(id, "licence.status", {})
      .then((s) => live && setStatus(s))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [licensable, id]);

  // A copy from beta moves to stable once stable is published.
  useEffect(() => {
    if (channel !== "beta") return;
    liveChannel(id)
      .then((c) => {
        if (c === "stable") {
          setInstalledChannel(id, c);
          setChannel(c);
        }
      })
      .catch(() => undefined);
  }, [channel, id]);

  // Titled by the app's own name, like its toolbar and installed page (lib/appName.ts).
  const name = app?.name ?? "";
  const heading = sidebarLayout ? <h1 className="sr-only">{name}</h1> : <PageHeader title={name} />;
  if (!app)
    return (
      <>
        {heading}
        <EmptyState
          title={t("suggestedApps.missingTitle")}
          description={t("suggestedApps.missingBody")}
          action={{ label: t("plugins.goHome"), onClick: () => navigate("/") }}
        />
      </>
    );

  const installer = installerFor(app, target);
  const pending = installer?.pending === true;

  async function install() {
    if (!app) return;
    setError(null);
    setProgress(null);
    setInstalling(true);
    try {
      // If this fails, the app asks in the usual dialog when it first connects.
      if (app.scopes?.length) await grantSuggestedApp(app).catch(() => undefined);
      setChannel(await installSuggestedApp(app));
      setOpened(true);
      toast.success(t("suggestedApps.opened", { name: app.name }));
    } catch (err) {
      // A waiting key stays: a copy from the publisher's website gets it too.
      const message = installErrorKey(err);
      if (message) setError(t(message, { name: app.name }));
    } finally {
      setInstalling(false);
    }
  }

  async function submitKey(e: FormEvent) {
    e.preventDefault();
    if (!app) return;
    const clean = cleanLicenceKey(key);
    setLicenceError(null);
    setActivated(null);
    if (!clean.startsWith(app.licenceKeyPrefix ?? "")) return setKeyHint(true);
    setKeyHint(false);
    if (manifest) return void activate(clean);
    try {
      await awaitInstall(app.id, clean);
      setKey("");
    } catch {
      return setLicenceError(t("suggestedApps.cull.keySaveFailed"));
    }
    // Installs now when Lifer can; otherwise the key waits for a copy from the website.
    if (!standalone && !installing && installer && !installer.pending) void install();
  }

  async function openStandalone() {
    if (!app) return;
    try {
      await openInstalled(app.id);
    } catch (err) {
      setError(t(installErrorKey(err) ?? "suggestedApps.failed", { name: app.name }));
    }
  }

  function hide() {
    // Leave first: with suggestions off this page's app no longer exists.
    navigate("/");
    setShowSuggestedApps(false);
  }

  const stage = progress?.stage ?? "downloading";
  const percent =
    stage === "downloading" && progress && progress.total > 0 ? (progress.downloaded / progress.total) * 100 : null;
  const stageIndex = STEPS.findIndex(([s]) => s === stage);
  // The publisher's website is the way whenever Lifer can't install here.
  const website = !installer || error !== null;
  const licenceLine = activated === null && status && statusText(t, status);
  const beta = channel === "beta" && status?.kind !== "beta";
  // Someone already licensed needs neither the key field nor the shop.
  const offerLicence = licensable && !status?.licensed;
  const cull = app.offer === "cull";
  const shots = cull ? (app.screenshots ?? []).slice(0, CULL_SHOT_ALTS.length) : [];
  return (
    <>
      {heading}
      <main className="@container mx-auto flex w-full max-w-5xl flex-col gap-10 px-5 py-6 text-ink">
        <section className="grid items-center gap-8 @4xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="rise-in flex min-w-0 flex-col gap-5">
            <div className="flex flex-col gap-2">
              <h2 className="flex flex-wrap items-center gap-3 text-title-1 font-semibold break-words">
                {app.wordmarkSrc ? (
                  <AppLogo
                    src={app.wordmarkSrc}
                    srcDark={app.wordmarkSrcDark}
                    alt={app.name}
                    // design-token: the wordmark's own height, as large as a heading needs.
                    className="h-12 w-auto max-w-full"
                  />
                ) : (
                  app.name
                )}
                {beta && (
                  <span className="rounded-control border border-line px-1.5 text-footnote font-normal text-muted">
                    {t("suggestedApps.cull.beta")}
                  </span>
                )}
              </h2>
              {licenceLine && <p className="text-callout text-muted break-words">{licenceLine}</p>}
            </div>
            <div className="flex flex-col gap-2">
              {cull && (
                <p className="text-title-2 font-semibold break-words">
                  {t("suggestedApps.cull.tagline", { name: app.name })}
                </p>
              )}
              <p className="text-muted break-words">{app.description}</p>
            </div>
            {cull && (
              <div className="flex flex-col gap-0.5 break-words">
                <p className="text-headline font-semibold">{t("suggestedApps.cull.trial")}</p>
                <p className="text-callout">{t(PRICE_KEYS[priceKeyFor(navigator.language)])}</p>
                <p className="text-footnote text-muted">{t("suggestedApps.cull.terms")}</p>
              </div>
            )}
            {app.pricingText && <p className="text-callout break-words">{app.pricingText}</p>}
            {manifest ? (
              <div className="flex flex-col gap-2">
                <p>{t("suggestedApps.installed", { name: app.name })}</p>
                <div>
                  <Button onClick={() => navigate(pluginPath(app.id))}>
                    {t("suggestedApps.open", { name: app.name })}
                  </Button>
                </div>
              </div>
            ) : standalone ? (
              <div className="flex flex-col gap-2">
                <p className="break-words">{t("suggestedApps.alreadyInstalled", { name: app.name })}</p>
                <div>
                  <Button onClick={() => void openStandalone()}>{t("suggestedApps.open", { name: app.name })}</Button>
                </div>
              </div>
            ) : installer ? (
              installing ? (
                <div className="flex flex-col gap-2">
                  <ol className="list-decimal space-y-1 pl-5 text-callout" aria-label={t("suggestedApps.steps")}>
                    {STEPS.map(([s, key], i) => (
                      <li
                        key={s}
                        aria-current={i === stageIndex ? "step" : undefined}
                        className={i === stageIndex ? "font-semibold" : i < stageIndex ? "text-muted" : undefined}
                      >
                        {t(key, { name: app.name })}
                      </li>
                    ))}
                  </ol>
                  <ProgressBar value={percent} label={t(STEPS[stageIndex][1], { name: app.name })} />
                  <div>
                    <Button variant="secondary" onClick={() => void cancelInstall(id)}>
                      {t("suggestedApps.cancel")}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <div>
                    <Button size="lg" disabled={pending} onClick={() => void install()}>
                      {pending
                        ? t("suggestedApps.soon")
                        : app.offer
                          ? t("suggestedApps.cull.start")
                          : t("suggestedApps.install")}
                    </Button>
                  </div>
                  {/* Said before anything is fetched: what downloads, from where, and that nothing runs yet. */}
                  {!pending && (
                    <p className="text-footnote text-muted break-words">
                      {t("suggestedApps.disclosure", { host: installer.host })}
                    </p>
                  )}
                </div>
              )
            ) : (
              <p className="text-callout">{t("suggestedApps.noInstaller", { name: app.name })}</p>
            )}
            {opened && !installing && !manifest && !standalone && (
              <p className="text-callout break-words">{t("suggestedApps.afterInstall", { name: app.name })}</p>
            )}
            <FormMessage error={error} />
            {offerLicence && (
              <form className="flex flex-col gap-2" onSubmit={(e) => void submitKey(e)}>
                <label htmlFor="licence-key" className="text-callout font-semibold">
                  {t("suggestedApps.cull.keyLabel")}
                </label>
                <div className="flex flex-wrap gap-2">
                  <TextField
                    id="licence-key"
                    value={key}
                    onChange={(e) => {
                      setKey(e.target.value);
                      setKeyHint(false);
                    }}
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={keyHint || undefined}
                    aria-describedby={keyHint ? "licence-key-hint" : undefined}
                    placeholder={app.licenceKeyPrefix ? `${app.licenceKeyPrefix}\u2026` : undefined}
                    className="min-w-0 flex-1 basis-60 font-mono"
                  />
                  <Button type="submit" variant="secondary" loading={activating} disabled={!cleanLicenceKey(key)}>
                    {t("suggestedApps.cull.activate")}
                  </Button>
                </div>
                {keyHint && (
                  <p id="licence-key-hint" className="text-footnote text-muted break-words">
                    {t("suggestedApps.cull.keyHint", { prefix: app.licenceKeyPrefix })}
                  </p>
                )}
                {waitingKey && !manifest && (
                  <p className="text-footnote text-muted break-words">
                    {t("suggestedApps.cull.keyWaits", { name: app.name })}
                  </p>
                )}
              </form>
            )}
            {licensable && (
              <FormMessage
                error={licenceError}
                success={activated === null ? null : t("suggestedApps.cull.activated", { licensee: activated })}
              />
            )}
          </div>
          {shots[0] && <Screenshot src={shots[0]} alt={t(CULL_SHOT_ALTS[0])} eager />}
        </section>
        {cull && (
          <section className="grid items-center gap-8 @4xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            {shots[1] && <Screenshot src={shots[1]} alt={t(CULL_SHOT_ALTS[1])} />}
            <div className="flex min-w-0 flex-col gap-4">
              <ul className="flex flex-col divide-y divide-line break-words">
                {[t("suggestedApps.cull.point1"), t("suggestedApps.cull.point2"), t("suggestedApps.cull.point3")].map(
                  (point) => (
                    <li key={point} className="py-3 text-title-3 font-semibold first:pt-0">
                      {point}
                    </li>
                  ),
                )}
              </ul>
              <p className="text-callout break-words">{t("suggestedApps.cull.free")}</p>
            </div>
          </section>
        )}
        <section className="flex max-w-2xl flex-col gap-4 border-t border-line pt-6">
          <p className="text-callout text-muted break-words">
            {t("suggestedApps.madeBy", { publisher: app.publisher })}
          </p>
          {/* Pressing the button allows exactly these, so they're listed before it's pressed. */}
          {installer && !manifest && !standalone && !pending && !!app.scopes?.length && (
            <div className="text-callout break-words">
              <p>{t("suggestedApps.connects", { name: app.name })}</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {app.scopes.map((s) => (
                  <li key={s}>{appScopeLabel(t, s)}</li>
                ))}
              </ul>
            </div>
          )}
          {installer && !manifest && !standalone && !pending && installer.unsigned && (
            <p className="text-footnote text-muted break-words">
              {t("suggestedApps.noteWindowsUnsigned", { name: app.name })}
            </p>
          )}
          {installer && !manifest && !standalone && !pending && isIntelMac(target) && (
            <p className="text-footnote text-muted break-words">{t("suggestedApps.noteIntelMac")}</p>
          )}
          <div className="flex flex-wrap gap-x-4">
            {offerLicence && app.buyUrl && (
              <Button variant="link" onClick={() => openExternal(app.buyUrl!)}>
                {t("suggestedApps.cull.buy", { name: app.name })}
              </Button>
            )}
            <Button variant="link" onClick={() => openExternal(app.homepage)}>
              {website && !manifest && !standalone
                ? t("suggestedApps.websiteInstead")
                : app.offer
                  ? t("suggestedApps.cull.learnMore")
                  : t("suggestedApps.website")}
            </Button>
            {app.licenseUrl && (
              <Button variant="link" onClick={() => openExternal(app.licenseUrl!)}>
                {t("suggestedApps.licence")}
              </Button>
            )}
          </div>
          <div className="border-t border-line pt-3">
            <Button variant="link" onClick={hide}>
              {t("suggestedApps.hide")}
            </Button>
            <p className="text-footnote text-muted">{t("suggestedApps.hideHint")}</p>
          </div>
        </section>
      </main>
    </>
  );
}
