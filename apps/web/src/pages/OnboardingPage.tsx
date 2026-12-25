import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Trans, useTranslation } from "react-i18next";
import { SPECIES_DOWNLOADS_PATH } from "../lib/speciesDownloads";
import type { FilingKind, LoadProgress, Mode, RegionSummary, TaxonClass } from "@lifer/shared";
import { taxonDisplayLabel, TAXON_GROUPS, GROUPED_TAXON_CLASSES, BUILT_MODES } from "@lifer/shared";
import { api } from "../api/client";
import { Logo } from "../components/Logo";
import Button from "../components/Button";
import RegionPicker from "../components/RegionPicker";
import PacksMap from "../components/PacksMap";
import { Spinner } from "../components/LoadingScreen";
import Pill from "../components/Pill";
import Chevron from "../components/Chevron";
import FormMessage from "../components/FormMessage";
import JobProgress from "../components/JobProgress";
import { usePackDownloadJob } from "../hooks/usePackDownloadStatus";
import PackProgress from "../components/PackProgress";
import ProgressBar from "../components/ProgressBar";
import SetupTips from "../components/SetupTips";
import { canContinueInBackground, packSetupState } from "../lib/packProgress";
import { timeLeftLabel } from "../lib/timeLeft";
import { useTimeLeft } from "../hooks/useTimeLeft";
import { useDeploymentMode } from "../hooks/useDeploymentMode";
import { useRegions } from "../hooks/useRegions";
import { useSettings } from "../hooks/useSettings";
import i18n from "../i18n";
import { errorMessage } from "../lib/errorMessage";
import { useConnection, usePackIndex } from "../lib/packIndex";
import ConnectionNote from "../components/ConnectionNote";
import { useJobPoll } from "../hooks/useJobPoll";
import type { JobStatus } from "@lifer/shared";
import { tauriInvoke } from "../lib/tauri";
import { availableChoice, availableTaxaByRegion, groupRegions, searchCountries } from "../lib/regionGrouping";
import { countryBoundariesResource } from "../lib/countryBoundaries";
import { ignore } from "../lib/ignore";
import Panel from "../components/Panel";
import { TOUR_STATE } from "../components/Tour";
import { ReadMyFolders } from "../components/FilingSummary";
import { startSetupImport } from "../lib/setupImport";
import { chooseFolder } from "../lib/filingRules";
import WhereFilesGo from "./settings/WhereFilesGo";
import { appBuild } from "../lib/appBuild";
import { bringOver, bringOverAvailable } from "../lib/bringOver";
import FilingStep from "./onboarding/FilingStep";
import ModesStep from "./onboarding/ModesStep";
import VehiclesStep from "./onboarding/VehiclesStep";

// Pre-selected animal groups: what most people photograph. Anything else is one click away.

const REIMPORT_URL = "/library/reimport";
const CANCEL_URL = "/offline-packs/download/cancel";

type Step = "regions" | "groups" | "done";
const STEP_NUMBER: Record<Step, number> = { regions: 1, groups: 2, done: 3 };

/** The country this computer's language setting names ("en-CA" is Canada), if any. A bare
 *  language ("es") names none: guessing one would offer Spain to everyone who speaks Spanish. */
function suggestedCountry(regions: RegionSummary[]): RegionSummary | null {
  let code: string | undefined;
  try {
    code = new Intl.Locale(navigator.language).region;
  } catch {
    return null;
  }
  if (!code) return null;
  return regions.find((r) => r.ebirdRegionCode === code && r.hasScopedChecklist) ?? null;
}

// Remembered as the last region (as the collection and import do), so with several countries
// neither opens on an empty region choice.
function rememberLastRegion(id: string) {
  try {
    localStorage.setItem("lifer:lastRegionId", id);
  } catch {
    // Losing this preference is harmless.
  }
}

/** The species list's first load: "Loading…" until its pace is measured, then the time left. */
function CatalogProgress({ progress }: { progress: LoadProgress | null }) {
  const { t } = useTranslation();
  const left = timeLeftLabel(useTimeLeft(progress?.processed ?? null, progress?.total ?? null), t);
  const fraction = progress && progress.total > 0 ? progress.processed / progress.total : null;
  return (
    <Panel className="space-y-2">
      <p className="text-headline font-semibold text-ink">{t("onboarding.regions.catalogLoading")}</p>
      <ProgressBar
        value={fraction}
        determinate={fraction !== null}
        size="xs"
        label={t("onboarding.regions.catalogLoading")}
      />
      {/* Holds its line when the time drops away in the last seconds, so nothing jumps. */}
      <p className="text-callout text-muted tabular-nums">{left ?? "\u00a0"}</p>
    </Panel>
  );
}

function toggled<T>(set: Set<T>, value: T): Set<T> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

// Beaver's first run wraps the Wildlife steps: it supplies what comes before and after them.
type BeaverSteps = { offset: number; total: number; resume: boolean; onBack: () => void; onFinish: () => void };

// Shown once, after the library is chosen (desktop) or the account is created (server). Three
// steps, each with a way back: where you photograph, which animals, and what to do first. The
// map and species recognition download by themselves meanwhile, with nothing to show.
function SetupFlow({ beaver }: { beaver?: BeaverSteps }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const desktop = useDeploymentMode() === "desktop";
  const [step, setStep] = useState<Step>(beaver?.resume ? "done" : "regions");
  const [backError, setBackError] = useState<string | null>(null);
  const [browseOpen, setBrowseOpen] = useState(false);
  // An earlier Lifer install's library in this folder: its countries and groups, offered back.
  const [existing, setExisting] = useState<{
    found: boolean;
    regions: string[];
    taxa: string[];
    checked: boolean;
  } | null>(null);
  const reimport = useJobPoll<JobStatus<{ imported?: number }>>(
    step === "done" && existing?.found ? "/library/reimport/status" : null,
  );
  // Pointing setup at an existing library means wanting it back: its photos come back by
  // themselves once its regions are in (the finish step), with the usual next steps beside them.
  const reimportStarted = useRef(false);
  const startReimport = reimport.start;
  useEffect(() => {
    if (step !== "done" || !existing?.found || reimportStarted.current) return;
    reimportStarted.current = true;
    void startReimport(REIMPORT_URL, {});
  }, [step, existing, startReimport]);

  const { regions, error: regionsError, refresh: refreshRegions } = useRegions();
  const { settings, error: settingsError, refresh: refreshSettings } = useSettings();
  const [selectedCountryIds, setSelectedCountryIds] = useState<Set<string>>(new Set());
  const [openContinentIds, setOpenContinentIds] = useState<Set<string>>(new Set());
  const [searchTerm, setSearchTerm] = useState("");
  const [focusCountryIds, setFocusCountryIds] = useState<string[] | undefined>(undefined);
  const boundariesState = countryBoundariesResource.use();
  // Without the outlines setup still works, from the search and the list.
  const boundaries = boundariesState.data ?? (boundariesState.error ? [] : null);
  const job = usePackDownloadJob();
  const status = job.status;
  // Last run's error is only ours to show once a download was started from this screen.
  const [startedHere, setStartedHere] = useState(false);

  const packIndex = usePackIndex(step !== "done");
  const connection = useConnection();
  const packsError = !packIndex.packs && !!packIndex.error;
  // null until the user touches a group: the defaults stand in until then.
  const [selectedTaxa, setSelectedTaxa] = useState<Set<TaxonClass> | null>(null);
  const [openTaxonGroups, setOpenTaxonGroups] = useState<Set<string>>(new Set());
  const namingStyles = settings?.speciesNamingStyles ?? [];
  const catalogLoading = settings?.catalogLoading ?? null;

  // Setup is for a library with no regions yet. One that has some (an existing folder, or Back
  // from the next page after finishing) goes to the collection, and so does one whose regions
  // are already downloading again from its recovery file (lib/collectionState.ts on the API).
  useEffect(() => {
    let cancelled = false;
    Promise.all([api.get("/offline-packs/index"), api.get("/offline-packs/download/status")])
      .then(([index, download]) => {
        const hasRegions = index.packs.some((p) => p.type === "region" && p.downloaded);
        if (!cancelled && !beaver?.resume && (hasRegions || download.running)) navigate("/", { replace: true });
      })
      .catch(ignore("Couldn't check for downloaded regions"));
    api
      .get("/library/existing")
      .then((res) => {
        if (!cancelled) setExisting(res);
      })
      .catch(ignore("Couldn't check for an existing library"));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- decided once, at mount
  }, [navigate]);

  // A new server loads its catalog in the background after starting (minutes on a NAS), so this
  // step can open before any country exists. Keep checking until they show up.
  const hasCountries = (regions ?? []).some((r) => r.parentId !== null);
  useEffect(() => {
    if (step !== "regions" || hasCountries || catalogLoading === "failed") return;
    if (regions === null && !regionsError) return;
    // Every second while it loads, so its time left is measured from enough readings.
    const timer = setTimeout(
      () => {
        refreshRegions().catch(ignore("Couldn't reload the region list"));
        refreshSettings().catch(ignore("Couldn't reload settings"));
      },
      catalogLoading === "running" ? 1000 : 3000,
    );
    return () => clearTimeout(timer);
  }, [step, regions, regionsError, hasCountries, catalogLoading, refreshRegions, refreshSettings]);

  const { continents, countriesByContinent, territoriesByContinent } = useMemo(
    () => groupRegions(regions ?? []),
    [regions],
  );
  const pickableByContinent = useMemo(() => {
    const map = new Map<string, RegionSummary[]>();
    for (const c of continents) {
      const list = [...(countriesByContinent.get(c.id) ?? []), ...(territoriesByContinent.get(c.id) ?? [])];
      if (list.length > 0) map.set(c.id, list);
    }
    return map;
  }, [continents, countriesByContinent, territoriesByContinent]);
  const countryById = useMemo(() => new Map((regions ?? []).map((r) => [r.id, r])), [regions]);
  const suggestion = useMemo(() => suggestedCountry(regions ?? []), [regions]);
  const taxaByRegion = useMemo(
    () => availableTaxaByRegion(packIndex.packs ?? [], regions ?? []),
    [packIndex.packs, regions],
  );
  const availableTaxa = useMemo(() => {
    const set = new Set<TaxonClass>();
    for (const id of selectedCountryIds) for (const taxon of taxaByRegion[id] ?? []) set.add(taxon);
    return [...set];
  }, [selectedCountryIds, taxaByRegion]);
  // Nothing is chosen until the user clicks, except an existing library's own groups (none listed means it had every group).
  const restoredTaxa = useMemo(() => {
    if (!existing?.found || !existing.checked) return null;
    const had = existing.taxa.length === 0 ? availableTaxa : availableTaxa.filter((t) => existing.taxa.includes(t));
    return had.length > 0 ? new Set(had) : null;
  }, [existing, availableTaxa]);
  // A choice made before Back and other countries only keeps the groups these countries have.
  const taxa = useMemo(
    () => availableChoice(selectedTaxa ?? restoredTaxa ?? new Set<TaxonClass>(), availableTaxa),
    [selectedTaxa, restoredTaxa, availableTaxa],
  );
  const searchResults = useMemo(
    () => searchCountries(regions ?? [], continents, searchTerm),
    [searchTerm, regions, continents],
  );
  // Its countries are chosen once the region list is in; the user can add or remove any. Waits for
  // the countries themselves: on a new install the list starts empty while the catalog loads.
  const [preselected, setPreselected] = useState(false);
  if (!preselected && existing?.found && regions && hasCountries && existing.regions.length > 0) {
    setPreselected(true);
    const ids = regions.filter((r) => r.hasScopedChecklist && existing.regions.includes(r.name)).map((r) => r.id);
    if (ids.length > 0) {
      setSelectedCountryIds((prev) => new Set([...prev, ...ids]));
      setFocusCountryIds(ids);
    }
  }

  const selectedCountries = [...selectedCountryIds]
    .map((id) => countryById.get(id))
    .filter((c): c is RegionSummary => !!c);

  function toggleCountry(id: string) {
    setSelectedCountryIds((prev) => toggled(prev, id));
  }
  function addCountry(country: RegionSummary) {
    setSelectedCountryIds((prev) => new Set(prev).add(country.id));
    setFocusCountryIds([country.id]);
  }
  function setGroup(group: TaxonClass[], on: boolean) {
    const next = new Set(taxa);
    for (const taxon of group) {
      if (on) next.add(taxon);
      else next.delete(taxon);
    }
    setSelectedTaxa(next);
  }

  const setup = packSetupState(status, startedHere);
  // In once the first pack is set up; the rest carries on, with its progress in the StatusTray.
  if (step === "groups" && setup === "ready") setStep("done");
  const firstCountryId = selectedCountries[0]?.id;
  useEffect(() => {
    if (step === "done" && firstCountryId) rememberLastRegion(firstCountryId);
  }, [step, firstCountryId]);

  async function startDownload() {
    setStartedHere(true);
    const regionNames = selectedCountries.map((c) => c.name);
    await job.start("/offline-packs/download-batch", {
      regionNames,
      taxa: taxa.size > 0 && taxa.size < availableTaxa.length ? [...taxa] : "all",
    });
  }

  // Back from the first step: the desktop app's setup choice (on this Mac, or a server).
  async function backToSetup() {
    setBackError(null);
    const invoke = tauriInvoke();
    if (!invoke) return;
    try {
      const result = (await invoke("return_to_setup")) as { error?: string } | null;
      // The desktop shell's own wording can be a raw file error, so the plain line stands in.
      if (result?.error) setBackError(t("onboarding.backFailed"));
    } catch (err) {
      setBackError(errorMessage(err, t("onboarding.backFailed")));
    }
  }

  const downloading = !!status?.running || job.starting;
  // A new collection opens on a country just downloaded: "All species" is empty until photos come in.
  const firstCountry = firstCountryId ? `/?region=${firstCountryId}` : "/";
  const back =
    step === "groups"
      ? () => setStep("regions")
      : step === "regions" && beaver
        ? beaver.onBack
        : step === "regions" && desktop && tauriInvoke()
          ? backToSetup
          : null;

  return (
    <div className="page-top flex min-h-screen flex-col bg-canvas px-page pb-16">
      <div className={`mx-auto w-full ${step === "groups" ? "max-w-2xl" : "max-w-4xl"}`}>
        <div className="flex min-h-10 items-center justify-between py-2">
          {back ? (
            <Button variant="ghost" onClick={back} disabled={downloading} className="-ml-3">
              <span aria-hidden="true">‹</span> {t("onboarding.back")}
            </Button>
          ) : (
            <Logo variant="wordmark" className="h-7 w-auto" />
          )}
          <span className="text-callout text-muted">
            {t("onboarding.stepOf", { step: (beaver?.offset ?? 0) + STEP_NUMBER[step], total: beaver?.total ?? 3 })}
          </span>
        </div>
        <FormMessage error={backError} />

        {step === "regions" && (
          <section className="mt-8 space-y-section" aria-labelledby="onboarding-title">
            <div>
              <h1 id="onboarding-title" className="text-large-title font-bold text-ink">
                {t("onboarding.regions.title")}
              </h1>
              <p className="mt-2 max-w-2xl text-title-3 text-muted">{t("onboarding.regions.description")}</p>
            </div>
            {existing?.found && (
              <div role="status" className="rounded-panel border border-accent/40 bg-accent/10 p-panel">
                <p className="text-headline font-semibold text-ink">{t("onboarding.existing.title")}</p>
                <p className="mt-1 text-callout text-muted">
                  {existing.regions.length > 0
                    ? t("onboarding.existing.withRegions")
                    : existing.checked
                      ? t("onboarding.existing.noRegions")
                      : t("onboarding.existing.notChecked")}
                </p>
              </div>
            )}

            {!regions && regionsError ? (
              <FormMessage error={t("onboarding.regions.regionsFailed")} />
            ) : !regions ? (
              <Spinner />
            ) : !hasCountries ? (
              settingsError && !settings ? (
                <Panel className="text-body text-ink">{t("onboarding.regions.catalogUnreachable")}</Panel>
              ) : catalogLoading === "failed" ? (
                <Panel className="text-body text-ink">{t("onboarding.regions.catalogFailed")}</Panel>
              ) : (
                <>
                  <CatalogProgress progress={settings?.catalogProgress ?? null} />
                  <SetupTips />
                </>
              )
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-3">
                  <div className="min-w-64 flex-1">
                    <RegionPicker
                      mode="multi"
                      search={{
                        term: searchTerm,
                        onTermChange: setSearchTerm,
                        results: searchResults,
                        onSelectResult: (r) => {
                          addCountry(r as RegionSummary);
                          setSearchTerm("");
                        },
                        placeholder: t("onboarding.regions.searchPlaceholder"),
                      }}
                    />
                  </div>
                  {suggestion && !selectedCountryIds.has(suggestion.id) && (
                    <Button variant="secondary" onClick={() => addCountry(suggestion)}>
                      {t("onboarding.regions.addSuggestion", { name: suggestion.name })}
                    </Button>
                  )}
                </div>

                {boundaries === null ? (
                  <Spinner />
                ) : boundaries.length > 0 ? (
                  <>
                    <PacksMap
                      countries={boundaries}
                      selectedIds={selectedCountryIds}
                      onToggleCountry={toggleCountry}
                      focusCountryIds={focusCountryIds}
                    />
                    <p className="text-callout text-muted">{t("onboarding.regions.mapHint")}</p>
                  </>
                ) : null}

                {selectedCountries.length > 0 && (
                  <div>
                    <h2 className="text-headline font-semibold text-ink">
                      {t("onboarding.regions.chosen", { count: selectedCountries.length })}
                    </h2>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {selectedCountries.map((c) => (
                        <Pill key={c.id} active onClick={() => toggleCountry(c.id)}>
                          {c.name}
                        </Pill>
                      ))}
                    </div>
                  </div>
                )}

                <details
                  className="rounded-panel border border-line bg-surface"
                  open={browseOpen}
                  onToggle={(e) => setBrowseOpen(e.currentTarget.open)}
                >
                  <summary className="flex cursor-pointer list-none items-center gap-2 px-panel py-3 text-headline font-medium text-ink">
                    <Chevron open={browseOpen} />
                    {t("onboarding.regions.browse")}
                  </summary>
                  <div className="space-y-3 px-panel pb-panel">
                    <RegionPicker
                      mode="multi"
                      items={continents.filter((c) => pickableByContinent.has(c.id))}
                      selectedIds={openContinentIds}
                      onToggleItem={(id) => setOpenContinentIds((prev) => toggled(prev, id))}
                    />
                    {continents
                      .filter((c) => openContinentIds.has(c.id))
                      .map((continent) => (
                        <div key={continent.id} className="space-y-1">
                          <p className="text-callout font-semibold text-ink">{continent.name}</p>
                          <RegionPicker
                            mode="multi"
                            items={pickableByContinent.get(continent.id) ?? []}
                            selectedIds={selectedCountryIds}
                            onToggleItem={toggleCountry}
                          />
                        </div>
                      ))}
                  </div>
                </details>

                <div className="flex justify-end">
                  <Button size="lg" disabled={selectedCountryIds.size === 0} onClick={() => setStep("groups")}>
                    {t("onboarding.continue")}
                  </Button>
                </div>
              </>
            )}
          </section>
        )}

        {step === "groups" && (
          <section className="mt-8 space-y-section" aria-labelledby="onboarding-title">
            <div>
              <h1 id="onboarding-title" className="text-large-title font-bold text-ink">
                {downloading ? t("onboarding.setup.title") : t("onboarding.groups.title")}
              </h1>
              <p className="mt-2 text-title-3 text-muted">
                {downloading ? (
                  t("onboarding.setup.description", { country: selectedCountries[0]?.name ?? "" })
                ) : (
                  <>
                    {t("onboarding.groups.description", {
                      regions: new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(
                        selectedCountries.map((c) => c.name),
                      ),
                    })}{" "}
                    {selectedTaxa === null &&
                      (restoredTaxa ? t("onboarding.groups.restored") : t("onboarding.groups.choose"))}
                  </>
                )}
              </p>
            </div>

            {downloading ? (
              <>
                <Panel>
                  <PackProgress
                    status={status}
                    onCancel={(downloadsOnly) =>
                      void job.cancel(CANCEL_URL, downloadsOnly ? { downloadsOnly } : undefined)
                    }
                    cancelling={job.cancelling}
                  />
                </Panel>
                {canContinueInBackground(status) && (
                  <div className="flex justify-end">
                    <Button
                      variant="secondary"
                      // On to the last step, where your photos and Lightroom are set up; it shows this download too.
                      onClick={() => setStep("done")}
                    >
                      {t("onboarding.setup.background")}
                    </Button>
                  </div>
                )}
                <SetupTips />
              </>
            ) : (
              <>
                {availableTaxa.length === 0 ? (
                  packIndex.indexUnavailable ? (
                    <ConnectionNote state={connection === "online" ? "slow" : connection} />
                  ) : (
                    <p className="text-body text-muted">
                      {packsError ? t("onboarding.groups.listFailed") : t("onboarding.groups.loading")}
                    </p>
                  )
                ) : (
                  <div className="space-y-4">
                    <div className="flex flex-wrap gap-2">
                      {availableTaxa
                        .filter((taxon) => !GROUPED_TAXON_CLASSES.has(taxon))
                        .map((taxon) => (
                          <Pill
                            key={taxon}
                            active={taxa.has(taxon)}
                            onClick={() => setSelectedTaxa(toggled(taxa, taxon))}
                          >
                            {taxonDisplayLabel(taxon, namingStyles)}
                          </Pill>
                        ))}
                    </div>
                    {TAXON_GROUPS.map((group) => {
                      const inGroup = group.taxa.filter((taxon) => availableTaxa.includes(taxon));
                      if (inGroup.length === 0) return null;
                      const chosen = inGroup.filter((taxon) => taxa.has(taxon)).length;
                      const isOpen = openTaxonGroups.has(group.key);
                      return (
                        <div key={group.key} className="rounded-panel border border-line bg-surface">
                          <div className="flex items-center justify-between gap-3 px-panel py-3">
                            {/* raw-control: the group's whole header row is its disclosure toggle */}
                            <button
                              type="button"
                              aria-expanded={isOpen}
                              onClick={() => setOpenTaxonGroups((prev) => toggled(prev, group.key))}
                              className="flex flex-1 items-center gap-2 text-left text-headline font-medium text-ink"
                            >
                              <Chevron open={isOpen} />
                              {group.label}
                              <span className="text-callout font-normal text-muted">
                                {t("onboarding.groups.chosenOf", { chosen, total: inGroup.length })}
                              </span>
                            </button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setGroup(inGroup, chosen < inGroup.length)}
                            >
                              {chosen < inGroup.length
                                ? t("onboarding.groups.addAll")
                                : t("onboarding.groups.removeAll")}
                            </Button>
                          </div>
                          {isOpen && (
                            <div className="flex flex-wrap gap-2 px-panel pb-panel">
                              {inGroup.map((taxon) => (
                                <Pill
                                  key={taxon}
                                  active={taxa.has(taxon)}
                                  onClick={() => setSelectedTaxa(toggled(taxa, taxon))}
                                >
                                  {taxonDisplayLabel(taxon, namingStyles)}
                                </Pill>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                <p className="text-callout text-muted">{t("onboarding.groups.later")}</p>
                <FormMessage error={job.actionError} />
                {setup === "failed" && status?.error && (
                  <FormMessage error={errorMessage(status.error, t("onboarding.groups.downloadFailed"))} />
                )}
                <div className="flex items-center justify-end gap-3">
                  {taxa.size === 0 && availableTaxa.length > 0 && (
                    <p className="text-callout text-muted">{t("onboarding.groups.chooseOne")}</p>
                  )}
                  <Button
                    size="lg"
                    onClick={startDownload}
                    loading={job.starting}
                    disabled={connection === "offline" || (taxa.size === 0 && availableTaxa.length > 0)}
                  >
                    {t("onboarding.groups.download", { count: selectedCountryIds.size })}
                  </Button>
                </div>
              </>
            )}
          </section>
        )}

        {step === "done" && (
          <section className="mt-8 space-y-section" aria-labelledby="onboarding-title">
            <div>
              <h1 id="onboarding-title" className="text-large-title font-bold text-ink">
                {t("onboarding.done.title")}
              </h1>
              <p className="mt-2 text-title-3 text-muted">
                {existing?.found
                  ? t("onboarding.done.existingDescription")
                  : status?.running
                    ? t("onboarding.done.descriptionDownloading")
                    : t("onboarding.done.description")}
              </p>
            </div>
            {status?.running ? (
              <Panel>
                <PackProgress
                  status={status}
                  onCancel={(downloadsOnly) =>
                    void job.cancel(CANCEL_URL, downloadsOnly ? { downloadsOnly } : undefined)
                  }
                  cancelling={job.cancelling}
                />
              </Panel>
            ) : (
              startedHere &&
              status?.error && <FormMessage error={errorMessage(status.error, t("onboarding.groups.downloadFailed"))} />
            )}
            {existing?.found && !reimport.actionError && (
              <Panel>
                {reimport.status?.running || !reimport.status?.finishedAt ? (
                  <JobProgress status={reimport.status} phases={{}} fallbackLabel={t("onboarding.done.bringingBack")} />
                ) : reimport.status.error ? (
                  <div className="space-y-2">
                    <FormMessage error={t("onboarding.done.bringBackFailed")} />
                    <Button
                      variant="secondary"
                      loading={reimport.starting}
                      onClick={() => void startReimport(REIMPORT_URL, {})}
                    >
                      {t("common.retry")}
                    </Button>
                  </div>
                ) : (
                  <FormMessage success={t("onboarding.done.broughtBack")} />
                )}
              </Panel>
            )}
            {reimport.actionError && (
              <div className="space-y-2">
                <FormMessage error={reimport.actionError} />
                <Button
                  variant="secondary"
                  loading={reimport.starting}
                  onClick={() => void startReimport(REIMPORT_URL, {})}
                >
                  {t("common.retry")}
                </Button>
              </div>
            )}
            {/* A library being brought back already says where its photos are. */}
            {!existing?.found && <YourPhotos lightroom={desktop} generic={!!beaver} />}
            {beaver ? (
              <div className="flex justify-end">
                <Button size="lg" onClick={beaver.onFinish}>
                  {t("onboarding.continue")}
                </Button>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-3">
                  <Button size="lg" onClick={() => navigate(firstCountry, { replace: true })}>
                    {t("onboarding.done.collection")}
                  </Button>
                  <Button size="lg" variant="secondary" onClick={() => navigate("/import", { replace: true })}>
                    {existing?.found ? t("onboarding.done.importMore") : t("onboarding.done.import")}
                  </Button>
                </div>
                <div className="-ml-3 flex flex-wrap gap-1">
                  <Button variant="ghost" onClick={() => navigate(firstCountry, { replace: true, state: TOUR_STATE })}>
                    {t("tour.start")}
                  </Button>
                </div>
              </>
            )}
            <p className="text-callout text-muted">
              <Trans
                i18nKey="onboarding.done.downloadMore"
                components={{ a: <Link to={SPECIES_DOWNLOADS_PATH} className="underline" /> }}
              />
            </p>
          </section>
        )}
      </div>
    </div>
  );
}

type PhotosStep = "ask" | "reading" | "kept" | "adjust" | "fresh";
const FRESH_KINDS: FilingKind[] = ["edit", "raw"];

/** "Do you already have wildlife photos?", answered while the species lists download: Lifer reads
 *  how the user already files them and keeps it, or they pick a layout. Skippable: the next steps
 *  sit below it either way. */
function YourPhotos({ lightroom, generic = false }: { lightroom: boolean; generic?: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [step, setStep] = useState<PhotosStep>("ask");
  const [first, setFirst] = useState<string | null>(null);
  // The kept folders started importing, or why they couldn't.
  const [importing, setImporting] = useState<{ started: boolean; error: string | null } | null>(null);
  async function showMeWhere() {
    const picked = await chooseFolder();
    if (!picked) return;
    setFirst(picked);
    setStep("reading");
  }
  const title =
    step === "fresh"
      ? t("onboarding.photos.freshTitle")
      : step === "kept" || step === "adjust"
        ? t("filing.title")
        : generic
          ? t("onboarding.photos.titleGeneric")
          : t("onboarding.photos.title");
  return (
    <section aria-labelledby="your-photos-title" className="space-y-3">
      <h2 id="your-photos-title" className="text-title-3 font-semibold text-ink">
        {title}
      </h2>
      {step === "ask" && (
        <div className="flex flex-wrap gap-3">
          <Button variant="secondary" onClick={() => void showMeWhere()}>
            {t("onboarding.photos.yes")}
          </Button>
          {/* A catalogue brings its folders, layout and marks in one go; it is a file on this computer. */}
          {lightroom && (
            <Button variant="secondary" onClick={() => navigate("/import/lightroom", { replace: true })}>
              {t("onboarding.photos.lightroom")}
            </Button>
          )}
          <Button variant="secondary" onClick={() => setStep("fresh")}>
            {t("onboarding.photos.no")}
          </Button>
        </div>
      )}
      {step === "reading" && first && (
        <Panel>
          <ReadMyFolders
            first={first}
            onChoose={(choice, folders) => {
              setStep(choice === null ? "ask" : choice === "layout" ? "fresh" : choice);
              // Kept as they are: the folders import where they are once the species lists are in.
              if (choice === "kept" || choice === "adjust")
                startSetupImport(folders).then(
                  () => setImporting({ started: true, error: null }),
                  (err: unknown) =>
                    setImporting({ started: false, error: errorMessage(err, t("onboarding.photos.importFailed")) }),
                );
            }}
          />
        </Panel>
      )}
      {importing?.error && <FormMessage error={importing.error} />}
      {step === "kept" && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <FormMessage
            success={
              importing?.started
                ? `${t("onboarding.photos.kept")} ${t("onboarding.photos.importStarted")}`
                : t("onboarding.photos.kept")
            }
          />
          <Button variant="link" onClick={() => setStep("adjust")}>
            {t("filing.adjust")}
          </Button>
        </div>
      )}
      {(step === "adjust" || step === "fresh") && (
        <>
          <Panel grouped>
            <WhereFilesGo kinds={step === "fresh" ? FRESH_KINDS : undefined} />
          </Panel>
          <p className="text-callout text-muted">{t("onboarding.photos.later")}</p>
        </>
      )}
    </section>
  );
}

type Stage = "modes" | "vehicles" | "setup" | "photos" | "filing";

/** Lifer's first run is the Wildlife setup alone. Beaver asks what you photograph first, then
 *  sets up only what the answer needs. */
export default function OnboardingPage() {
  return appBuild() === "beaver" ? <BeaverFirstRun /> : <SetupFlow />;
}

function BeaverFirstRun() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const desktop = useDeploymentMode() === "desktop";
  const { settings, setLocal } = useSettings();
  const [stage, setStep] = useState<Stage | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<Mode>>(new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resume, setResume] = useState(false);
  // A library brought over from Lifer is already set up: only other modes are asked about.
  const [broughtOver, setBroughtOver] = useState<boolean | null>(bringOverAvailable() ? null : false);
  useEffect(() => {
    if (!bringOverAvailable()) return;
    bringOver
      .status()
      .then((s) => setBroughtOver(s.phase === "done"))
      .catch(() => setBroughtOver(false));
  }, []);

  // Decided once from the account: someone who already answered carries on from there.
  if (stage === null && settings && broughtOver !== null) {
    if (settings.modesChosen) {
      setPicked(new Set(settings.modes));
      setStep(settings.modes.includes("wildlife") ? "setup" : "photos");
    } else {
      if (broughtOver) setPicked(new Set(settings.modes));
      setStep("modes");
    }
  }
  if (!stage) return <Spinner />;

  const modes = BUILT_MODES.filter((m) => picked.has(m));
  const wildlife = picked.has("wildlife");
  // Vehicles asks one more question, right after the modes.
  const vehicles = picked.has("vehicles");
  const extra = vehicles ? 1 : 0;
  const total = (broughtOver ? 1 : wildlife ? 5 : 3) + extra;
  const afterModes = vehicles ? "vehicles" : wildlife ? "setup" : "photos";

  async function saveModes() {
    setSaving(true);
    setError(null);
    try {
      const res = await api.put("/settings/modes", { modes });
      setLocal({ modes: res.modes, modesChosen: true });
      setResume(false);
      if (broughtOver && !vehicles) navigate("/", { replace: true });
      else setStep(afterModes);
    } catch (err) {
      setError(errorMessage(err, t("onboarding.modes.saveFailed")));
    } finally {
      setSaving(false);
    }
  }

  if (stage === "setup")
    return (
      <SetupFlow
        beaver={{
          offset: 1 + extra,
          total,
          resume,
          onBack: () => setStep(vehicles ? "vehicles" : "modes"),
          onFinish: () => setStep("filing"),
        }}
      />
    );

  const back =
    stage === "vehicles"
      ? () => setStep("modes")
      : stage === "photos"
        ? () => setStep(vehicles ? "vehicles" : "modes")
        : stage === "filing"
          ? () => {
              setResume(true);
              setStep(wildlife ? "setup" : "photos");
            }
          : null;
  const number = stage === "modes" ? 1 : stage === "vehicles" ? 2 : stage === "photos" ? 2 + extra : total;

  return (
    <div className="page-top flex min-h-screen flex-col bg-canvas px-page pb-16">
      <div className="mx-auto w-full max-w-4xl">
        <div className="flex min-h-10 items-center justify-between py-2">
          {back ? (
            <Button variant="ghost" onClick={back} className="-ml-3">
              <span aria-hidden="true">‹</span> {t("onboarding.back")}
            </Button>
          ) : (
            <Logo variant="wordmark" className="h-7 w-auto" />
          )}
          {total > 1 && (
            <span className="text-callout text-muted">{t("onboarding.stepOf", { step: number, total })}</span>
          )}
        </div>
        {stage === "modes" && (
          <ModesStep
            picked={picked}
            onToggle={(m) => setPicked((prev) => toggled(prev as Set<Mode>, m))}
            onContinue={() => void saveModes()}
            saving={saving}
            error={error}
            broughtOver={broughtOver === true}
          />
        )}
        {stage === "vehicles" && (
          <VehiclesStep
            onDone={() => (broughtOver ? navigate("/", { replace: true }) : setStep(wildlife ? "setup" : "photos"))}
          />
        )}
        {stage === "photos" && (
          <section className="mt-8 space-y-section" aria-labelledby="onboarding-title">
            <h1 id="onboarding-title" className="text-large-title font-bold text-ink">
              {t("onboarding.done.title")}
            </h1>
            <YourPhotos lightroom={desktop} generic />
            <div className="flex justify-end">
              <Button size="lg" onClick={() => setStep("filing")}>
                {t("onboarding.continue")}
              </Button>
            </div>
          </section>
        )}
        {stage === "filing" && (
          <FilingStep
            modes={modes}
            onChange={() => navigate("/settings/library", { replace: true })}
            onFinish={() => navigate("/", { replace: true })}
          />
        )}
      </div>
    </div>
  );
}
