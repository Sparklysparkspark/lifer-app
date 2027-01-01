import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { JobStatus } from "@lifer/shared";
import { api, apiPath } from "../../api/client";
import Button from "../../components/Button";
import { FolderBrowser } from "../../components/FolderPicker";
import FolderDropHint from "../../components/FolderDropHint";
import FolderList from "../../components/FolderList";
import FormMessage from "../../components/FormMessage";
import JobProgress from "../../components/JobProgress";
import SegmentedControl from "../../components/SegmentedControl";
import SpeciesPicker, { type SpeciesResult } from "../../components/SpeciesPicker";
import { useFolderDrop } from "../../hooks/useFolderDrop";
import { useJobPoll } from "../../hooks/useJobPoll";
import { usePersistedState } from "../../hooks/usePersistedState";
import { formatNumber } from "../../lib/format";
import { ignore } from "../../lib/ignore";
import { pickFolderNative } from "../../lib/pickFolderNative";
import { useSpeciesName } from "../../lib/speciesName";
import { REIMPORT_PHASES } from "../settings/phases";
import Panel from "../../components/Panel";
import { SettingRow } from "../settings/shared";

type Status = JobStatus<unknown> & {
  processedJpegs: number;
  totalJpegs: number;
  processedRaws: number;
  totalRaws: number;
  copied?: number;
  copyTotal?: number;
  jpegsRecovered: number;
  jpegsAlreadyKnown: number;
  rawsRecovered: number;
  jpegsRejected: number;
};

// A folder sorted by species before Lifer: every photo in it is filed as the species picked, in
// place or as a copy. Runs as the library's one background scan, like Settings' folder import.
export default function SpeciesFolderImport() {
  const { t } = useTranslation();
  const name = useSpeciesName();
  const job = useJobPoll<Status>("/library/reimport/status", { intervalMs: 1500 });
  const status = job.status;
  const [folder, setFolder] = useState<string | null>(null);
  const [picked, setPicked] = useState<SpeciesResult | null>(null);
  // The species the folder's name names: offered until the user picks one.
  const [guess, setGuess] = useState<{ folder: string; species: SpeciesResult } | null>(null);
  const guessed = guess && guess.folder === folder ? guess.species : null;
  const species = picked ?? guessed;
  const [changing, setChanging] = useState(false);
  const [copy, setCopy] = usePersistedState("speciesFolderCopy", false);
  const [browsing, setBrowsing] = useState(false);
  // The species of the run started here, for its summary and link.
  const [ran, setRan] = useState<SpeciesResult | null>(null);
  const busy = job.starting || !!status?.running;
  const drop = useFolderDrop(null, (paths) => !busy && setFolder(paths[0]));

  useEffect(() => {
    if (!folder) return;
    let current = true;
    api
      .get(apiPath("/library/inspect-folder", {}, { path: folder }))
      .then((r) => current && r.species && setGuess({ folder, species: r.species }))
      .catch(ignore("Couldn't inspect the folder"));
    return () => {
      current = false;
    };
  }, [folder]);

  async function chooseFolder() {
    const native = await pickFolderNative();
    if (native === undefined) setBrowsing(true);
    else if (native) setFolder(native);
  }

  async function start() {
    if (!folder || !species) return;
    if (await job.start("/library/reimport", { paths: [folder], speciesId: species.id, copy })) setRan(species);
  }

  const chooseLabel = t("import.speciesFolder.folder.choose");
  const mine = ran && status;
  const copying = mine && status.phase === "copying";
  return (
    // The whole section takes a dropped folder.
    <section {...drop.dropProps} aria-labelledby="species-folder-heading" className="space-y-3">
      <h2 id="species-folder-heading" className="text-callout font-semibold text-ink">
        {t("import.speciesFolder.title")}
      </h2>
      <div className={`rounded-panel transition-colors ${drop.dragging ? "ring-2 ring-accent" : ""}`}>
        <Panel grouped>
          <SettingRow
            label={t("import.speciesFolder.folder.label")}
            description={t("import.speciesFolder.description")}
            control={
              <Button size="sm" variant="secondary" onClick={chooseFolder} disabled={busy}>
                {chooseLabel}
              </Button>
            }
          >
            {folder && (
              <FolderList
                label={t("import.speciesFolder.folder.label")}
                folders={[{ path: folder }]}
                onRemove={busy ? undefined : () => setFolder(null)}
              />
            )}
            <FolderDropHint hint={drop.hint} button={chooseLabel} />
            {browsing && (
              <FolderBrowser
                onChoose={(path) => {
                  setFolder(path);
                  setBrowsing(false);
                }}
                onCancel={() => setBrowsing(false)}
              />
            )}
          </SettingRow>
          <SettingRow
            label={t("import.speciesFolder.species.label")}
            description={!picked && guessed ? t("import.speciesFolder.species.guessed") : undefined}
            control={
              species &&
              !changing && (
                <Button size="sm" variant="secondary" onClick={() => setChanging(true)} disabled={busy}>
                  {t("import.speciesFolder.species.change")}
                </Button>
              )
            }
          >
            {species && !changing ? (
              <p className="break-words text-callout font-medium text-ink">{name(species)}</p>
            ) : (
              <SpeciesPicker
                inline
                autoFocus={changing}
                placeholder={t("import.speciesFolder.species.placeholder")}
                onSelect={(r) => {
                  setPicked(r);
                  setChanging(false);
                }}
                onCancel={species ? () => setChanging(false) : undefined}
              />
            )}
          </SettingRow>
          <SettingRow label={t("import.speciesFolder.files.label")}>
            <SegmentedControl
              label={t("import.speciesFolder.files.label")}
              value={copy ? "copy" : "inPlace"}
              options={[
                { value: "inPlace", label: t("import.speciesFolder.files.inPlace") },
                { value: "copy", label: t("import.speciesFolder.files.copy") },
              ]}
              onChange={(v) => setCopy(v === "copy")}
            />
          </SettingRow>
        </Panel>
      </div>
      <div className="space-y-2">
        <Button onClick={() => void start()} disabled={busy || !folder || !species}>
          {status?.running ? t("settings.reimport.import.importing") : t("import.speciesFolder.start")}
        </Button>
        {mine && status.running && (
          <JobProgress
            status={
              copying ? { ...status, downloadedBytes: status.copied ?? 0, totalBytes: status.copyTotal ?? 0 } : status
            }
            phases={REIMPORT_PHASES}
            detail={
              copying
                ? undefined
                : t("settings.reimport.import.progress", {
                    photos: formatNumber(status.processedJpegs),
                    totalPhotos: formatNumber(status.totalJpegs),
                    raws: formatNumber(status.processedRaws),
                    totalRaws: formatNumber(status.totalRaws),
                  })
            }
            onCancel={() => void job.cancel("/library/reimport/cancel")}
            cancelling={job.cancelling}
          />
        )}
        {mine && !status.running && status.finishedAt !== null && (
          <div className="space-y-1 text-footnote text-muted">
            <p>
              {t("settings.reimport.summary.added", {
                count: status.jpegsRecovered,
                known: status.jpegsAlreadyKnown,
                raws: status.rawsRecovered,
              })}
            </p>
            {status.jpegsRejected > 0 && (
              <p>{t("settings.reimport.summary.rejected", { count: status.jpegsRejected })}</p>
            )}
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <Link to={`/species/${ran.id}`} className="text-accent underline">
                {t("import.speciesFolder.open", { species: name(ran) })}
              </Link>
              {/* A stray in the folder is worth a look once there's a set to compare. */}
              {status.jpegsRecovered >= 2 && (
                <Link to={`/species/${ran.id}?checkStrays=1`} className="text-accent underline">
                  {t("species.strays.check")}
                </Link>
              )}
            </div>
          </div>
        )}
        <FormMessage error={job.actionError ?? (mine ? status.error : null)} />
      </div>
    </section>
  );
}
