import { useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link, useLocation } from "react-router-dom";
import { outermostFolders, type CullMarksOption, type JobStatus } from "@lifer/shared";
import { api, ApiError, apiPath } from "../../api/client";
import Button from "../../components/Button";
import Checkbox from "../../components/Checkbox";
import { FolderBrowser } from "../../components/FolderPicker";
import { pickFoldersNative } from "../../lib/pickFolderNative";
import FormMessage from "../../components/FormMessage";
import FolderList from "../../components/FolderList";
import { formatNumber, metaLine } from "../../lib/format";
import JobProgress from "../../components/JobProgress";
import Select from "../../components/Select";
import Switch from "../../components/Switch";
import { useMoveMode } from "../../hooks/useMoveMode";
import { useConfirm } from "../../hooks/useConfirm";
import { useServerInfo } from "../../hooks/useDeploymentMode";
import { useJobPoll } from "../../hooks/useJobPoll";
import { useFolderDrop } from "../../hooks/useFolderDrop";
import FolderDropHint from "../../components/FolderDropHint";
import { useStorageVolumes } from "../../hooks/useStorageVolumes";
import { REIMPORT_PHASES } from "./phases";
import SetAsideRow, { OPEN_LEFT_OUT } from "./SetAsideReview";
import { SettingRow, SettingsGroup } from "./shared";
import { ignore } from "../../lib/ignore";
import { SPECIES_DOWNLOADS_PATH } from "../../lib/speciesDownloads";

// Files that failed with an error carry no content hash; the rest are kept as set-aside files.
interface UnmatchedFile {
  relativePath: string;
  contentHash: string | null;
}

type ReimportStatus = JobStatus<{ missingReferenceData: string[] }> & {
  processedJpegs: number;
  totalJpegs: number;
  processedRaws: number;
  totalRaws: number;
  jpegsRecovered: number;
  jpegsAlreadyKnown: number;
  jpegsRelinked: number;
  jpegsMoved: number;
  jpegsIgnored: number;
  jpegsRejected: number;
  jpegsHidden: number;
  jpegsNotWildlife: number;
  jpegsMaybeWildlife: number;
  /** Photos added as General; their ids come from /library/reimport/general-ids. */
  generalCount: number;
  unmatched: UnmatchedFile[];
  rawsRecovered: number;
  rawsAlreadyKnown: number;
  rawsRelinked: number;
  rawsMoved: number;
  rawsUnmatched: number;
  currentFolder: number;
  folders: {
    path: string;
    files: number | null;
    added: number;
    alreadyKnown: number;
    leftOut: number;
    missing: boolean;
  }[];
};

const trimmed = (p: string) => p.replace(/[\\/]+$/, "");

/** Location state that pre-fills the folders to import (Lightroom's "Import their folders"). */
export const IMPORT_FOLDERS = "importFolders";

// Brings photos already on disk into Lifer: any folder (another app's layout, or another Lifer
// library with everything its record holds), or a rescan of this library to rebuild what's missing.
export default function LibraryReimportSection() {
  const { t } = useTranslation();
  const job = useJobPoll<ReimportStatus>("/library/reimport/status", { intervalMs: 1500 });
  const status = job.status;
  const confirm = useConfirm();
  const { volumes } = useStorageVolumes();
  // Move to Wildlife for what the import added as General: the ids are fetched once, on the click.
  const moveMode = useMoveMode(() => {});
  const generalIds = useRef<{ at: unknown; ids: string[] } | null>(null);
  async function moveGeneralToWildlife() {
    let known: { at: unknown; ids: string[] } | null = generalIds.current;
    if (!known || known.at !== status?.finishedAt) {
      const res = await api.get("/library/reimport/general-ids").catch(() => ({ captureIds: [] as string[] }));
      known = generalIds.current = { at: status?.finishedAt, ids: res.captureIds };
    }
    if (known.ids.length > 0) void moveMode.move(known.ids, "wildlife");
  }
  const connectedVolumes = volumes.filter((v) => v.connected);
  const serverInfo = useServerInfo();
  const isServer = serverInfo?.deploymentMode === "server";
  const [volumeId, setVolumeId] = useState("");
  // Several folders import as one run, with the same options.
  const location = useLocation();
  const asked = (location.state as Record<string, unknown> | null)?.[IMPORT_FOLDERS] as string[] | undefined;
  const [folders, setFolders] = useState<string[]>(() => outermostFolders(asked ?? []));
  const [linkedAt, setLinkedAt] = useState(location.key);
  if (asked && linkedAt !== location.key) {
    setLinkedAt(location.key);
    setFolders(outermostFolders(asked));
  }
  const sectionRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (asked) sectionRef.current?.scrollIntoView?.({ block: "start" });
  }, [asked, location.key]);
  const addFolders = (paths: string[]) => setFolders((prev) => outermostFolders([...prev, ...paths]));
  const folderDrop = useFolderDrop(null, (paths) => !status?.running && addFolders(paths));
  // A reload mid-import (or after it) rebuilds the list and its notes from the run on the server.
  const [restored, setRestored] = useState(false);
  if (status && !restored) {
    setRestored(true);
    if (!asked && folders.length === 0 && status.folders?.length) setFolders(status.folders.map((f) => f.path));
  }
  // Off by default: a one-off import. On, the folders also join watched folders.
  const [watch, setWatch] = useState(false);
  const [watchError, setWatchError] = useState<string | null>(null);
  // Only a single folder is checked for being a Lifer library.
  const folder = folders.length === 1 ? folders[0] : "";
  const [browsing, setBrowsing] = useState(false);
  const [moveIn, setMoveIn] = useState(false);
  // Null until chosen. Rejects are skipped from a new folder, but a Lifer library (or a rescan of
  // this one) keeps them hidden: they were imported on purpose, and a recovery shouldn't drop them.
  const [chosenCullMarks, setCullMarks] = useState<CullMarksOption | null>(null);
  // The folder a Lifer library was found in, so a stale answer for an older path never shows.
  const [liferLibraryAt, setLiferLibraryAt] = useState<string | null>(null);

  useEffect(() => {
    // Absolute paths only: POSIX, a Windows drive with either slash, or a UNC share.
    if (!/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(folder)) return;
    let current = true;
    const timer = setTimeout(() => {
      api
        .get(apiPath("/library/inspect-folder", {}, { path: folder }))
        .then((r) => current && setLiferLibraryAt(r.liferLibrary ? folder : null))
        .catch(ignore("Couldn't inspect the folder"));
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [folder]);
  const liferLibrary = liferLibraryAt === folder && folder !== "";
  const cullMarks: CullMarksOption = chosenCullMarks ?? (folders.length === 0 || liferLibrary ? "hide" : "skip");

  async function chooseFolder() {
    const native = await pickFoldersNative();
    if (native === undefined) {
      setBrowsing(true);
      return;
    }
    if (native === null) return;
    addFolders(native);
  }

  async function importFolder() {
    const ok = await confirm({
      title: t("settings.reimport.importConfirm.title", { count: folders.length }),
      message: t("settings.reimport.importConfirm.message", {
        folder,
        count: folders.length,
        files: moveIn ? "move" : "inPlace",
        library: liferLibrary ? "lifer" : "other",
      }),
      confirmLabel: t("settings.reimport.import.button"),
    });
    if (!ok) return;
    setWatchError(null);
    if (!(await job.start("/library/reimport", { paths: folders, organize: moveIn, cullMarks })) || !watch) return;
    // A folder that's gone is skipped by the import too; only other failures are said.
    const failed = await Promise.all(
      folders.map((path) =>
        api.post("/library/watched-folders", { path, merge: true }).then(
          () => false,
          (err) => !(err instanceof ApiError && err.status === 400),
        ),
      ),
    );
    if (failed.some(Boolean)) setWatchError(t("settings.reimport.folder.watchFailed"));
  }

  async function rescan() {
    const drive = volumeId ? connectedVolumes.find((v) => v.id === volumeId)?.label : null;
    const ok = await confirm({
      title: t("settings.reimport.rescanConfirm.title"),
      message: drive
        ? t("settings.reimport.rescanConfirm.messageDrive", { drive })
        : t("settings.reimport.rescanConfirm.message"),
      confirmLabel: t("settings.reimport.rescan.button"),
    });
    if (!ok) return;
    await job.start("/library/reimport", volumeId ? { volumeId, cullMarks } : { cullMarks });
  }

  async function cancel() {
    const ok = await confirm({
      title: t("settings.reimport.cancelConfirm.title"),
      message: t("settings.reimport.cancelConfirm.message"),
      confirmLabel: t("settings.reimport.cancelConfirm.confirm"),
      cancelLabel: t("settings.reimport.cancelConfirm.keepGoing"),
      danger: true,
    });
    if (ok) await job.cancel("/library/reimport/cancel");
  }

  // Unreachable status endpoint: this section just doesn't render.
  if (status === null) return null;
  const busy = job.starting || status.running;
  const missingReferenceData = status.result?.missingReferenceData ?? [];
  const relinked = status.jpegsRelinked + status.rawsRelinked;
  const moved = status.jpegsMoved + status.rawsMoved;
  const finished = !status.running && status.finishedAt !== null;
  const unreadable = status.unmatched.filter((f) => !f.contentHash).length;
  // Each folder's counts from the run, under its row, when several ran together.
  const several = (status.folders?.length ?? 0) > 1;
  const folderNote = (path: string) => {
    const f = several ? status.folders.find((r) => trimmed(r.path) === trimmed(path)) : undefined;
    if (!f) return undefined;
    if (f.missing) return t("settings.reimport.folder.skipped");
    if (f.files === null) return status.running ? t("settings.reimport.folder.waiting") : undefined;
    return metaLine([
      status.running && status.folders.indexOf(f) + 1 === status.currentFolder && t("settings.reimport.folder.reading"),
      t("settings.reimport.folder.files", { count: f.files, formatted: formatNumber(f.files) }),
      (finished || f.added > 0) &&
        t("settings.reimport.folder.added", { count: f.added, formatted: formatNumber(f.added) }),
      f.alreadyKnown > 0 &&
        t("settings.reimport.folder.known", { count: f.alreadyKnown, formatted: formatNumber(f.alreadyKnown) }),
      f.leftOut > 0 && t("settings.reimport.folder.leftOut", { count: f.leftOut, formatted: formatNumber(f.leftOut) }),
    ]);
  };
  const chooseLabel = t(folders.length > 0 ? "settings.reimport.folder.add" : "settings.reimport.folder.choose");
  // Opens Photos without wildlife below, at that group.
  const seeLeftOut = (kind: "notWildlife" | "maybeWildlife") => (
    <Link to="" state={{ [OPEN_LEFT_OUT]: kind }} className="text-accent underline" />
  );

  return (
    <div ref={sectionRef}>
      <SettingsGroup title={t("settings.reimport.title")}>
        {/* Folders dropped here join the list (by their path: the desktop app on a Mac). */}
        <div
          {...folderDrop.dropProps}
          className={`transition-colors first:rounded-t-panel ${folderDrop.dragging ? "bg-accent/10 ring-2 ring-accent ring-inset" : ""}`}
        >
          <SettingRow
            label={t("settings.reimport.folder.label", { count: folders.length })}
            description={t(
              liferLibrary ? "settings.reimport.folder.liferLibrary" : "settings.reimport.folder.anyLayout",
            )}
          >
            {/* Picked, never typed: the folder browser reaches every folder this Lifer can. */}
            {folders.length > 0 && (
              <FolderList
                label={t("settings.reimport.folder.ariaLabel")}
                folders={folders.map((path) => ({ path, note: folderNote(path) }))}
                onRemove={busy ? undefined : (path) => setFolders((prev) => prev.filter((f) => f !== path))}
              />
            )}
            {folders.length > 0 && (
              <Checkbox checked={watch} onChange={setWatch} disabled={busy}>
                {t("settings.reimport.folder.watch", { count: folders.length })}
              </Checkbox>
            )}
            <FormMessage error={watchError} />
            <Button size="sm" variant="secondary" onClick={chooseFolder} disabled={busy}>
              {chooseLabel}
            </Button>
            <FolderDropHint hint={folderDrop.hint} button={chooseLabel} />
            {isServer && serverInfo.libraryRoots.length === 0 && (
              <p className="text-footnote text-muted">{t("settings.reimport.folder.serverRootsHint")}</p>
            )}
            {browsing && (
              <FolderBrowser
                multiple
                onChoose={(paths) => {
                  addFolders(paths);
                  setBrowsing(false);
                }}
                onCancel={() => setBrowsing(false)}
              />
            )}
          </SettingRow>
        </div>
        <SettingRow
          label={t("settings.reimport.moveIn.label")}
          description={t("settings.reimport.moveIn.description")}
          control={
            <Switch label={t("settings.reimport.moveIn.label")} checked={moveIn} onChange={setMoveIn} disabled={busy} />
          }
        />
        <SettingRow
          label={t("settings.reimport.rejected.label")}
          description={t("settings.reimport.rejected.description")}
          control={
            <Select
              id="reimport-cull-marks"
              aria-label={t("settings.reimport.rejected.ariaLabel")}
              variant="form"
              value={cullMarks}
              onChange={(e) => setCullMarks(e.target.value as CullMarksOption)}
              disabled={busy}
            >
              <option value="skip">{t("settings.reimport.rejected.skip")}</option>
              <option value="hide">{t("settings.reimport.rejected.hide")}</option>
              <option value="ignore">{t("settings.reimport.rejected.ignore")}</option>
            </Select>
          }
        />
        <SettingRow
          label={t("settings.reimport.import.label")}
          description={t(
            finished && status.cancelled ? "settings.reimport.import.stopped" : "settings.reimport.import.description",
          )}
          control={
            <Button size="sm" onClick={importFolder} disabled={busy || folders.length === 0}>
              {status.running ? t("settings.reimport.import.importing") : t("settings.reimport.import.button")}
            </Button>
          }
        >
          {status.running && (
            <JobProgress
              status={status}
              phases={REIMPORT_PHASES}
              detail={metaLine([
                several &&
                  status.currentFolder > 0 &&
                  t("settings.reimport.import.folderOf", { index: status.currentFolder, total: status.folders.length }),
                t("settings.reimport.import.progress", {
                  photos: formatNumber(status.processedJpegs),
                  totalPhotos: formatNumber(status.totalJpegs),
                  raws: formatNumber(status.processedRaws),
                  totalRaws: formatNumber(status.totalRaws),
                }),
              ])}
              onCancel={cancel}
              cancelling={job.cancelling}
            />
          )}
          {status.running && status.jpegsNotWildlife + status.jpegsMaybeWildlife > 0 && (
            <p className="text-footnote text-muted">
              {t("settings.reimport.import.leftOutSoFar", {
                count: status.jpegsNotWildlife + status.jpegsMaybeWildlife,
              })}
            </p>
          )}
          {finished && (
            <div className="space-y-1 text-footnote text-muted">
              <p>
                {t("settings.reimport.summary.added", {
                  count: status.jpegsRecovered,
                  known: status.jpegsAlreadyKnown,
                  raws: status.rawsRecovered,
                })}
              </p>
              {moved > 0 && <p>{t("settings.reimport.summary.moved", { count: moved })}</p>}
              {relinked > 0 && <p>{t("settings.reimport.summary.relinked", { count: relinked })}</p>}
              {status.jpegsIgnored > 0 && (
                <p>{t("settings.reimport.summary.ignored", { count: status.jpegsIgnored })}</p>
              )}
              {status.jpegsRejected > 0 && (
                <p>{t("settings.reimport.summary.rejected", { count: status.jpegsRejected })}</p>
              )}
              {status.jpegsHidden > 0 && <p>{t("settings.reimport.summary.hidden", { count: status.jpegsHidden })}</p>}
              {status.generalCount > 0 && (
                <p>
                  {t("settings.reimport.summary.general", { count: status.generalCount })}{" "}
                  <Button variant="link" size="sm" onClick={() => void moveGeneralToWildlife()}>
                    {t("settings.reimport.summary.moveToWildlife")}
                  </Button>
                </p>
              )}
              {status.jpegsNotWildlife > 0 && (
                <p>
                  <Trans
                    i18nKey="settings.reimport.summary.notWildlife"
                    values={{ count: status.jpegsNotWildlife }}
                    components={{ a: seeLeftOut("notWildlife") }}
                  />
                </p>
              )}
              {status.jpegsMaybeWildlife > 0 && (
                <p>
                  <Trans
                    i18nKey="settings.reimport.summary.maybeWildlife"
                    values={{ count: status.jpegsMaybeWildlife }}
                    components={{ a: seeLeftOut("maybeWildlife") }}
                  />
                </p>
              )}
              {unreadable > 0 && <p>{t("settings.reimport.summary.unreadable", { count: unreadable })}</p>}
              {status.rawsUnmatched > 0 && (
                <p>{t("settings.reimport.summary.rawsUnmatched", { count: status.rawsUnmatched })}</p>
              )}
              {missingReferenceData.length > 0 && (
                <p>
                  <Trans
                    i18nKey="settings.reimport.summary.missingReferenceData"
                    values={{ count: missingReferenceData.length }}
                    components={{
                      a: (
                        <Link
                          to={`${SPECIES_DOWNLOADS_PATH}?missing=${encodeURIComponent(missingReferenceData.join(","))}`}
                          className="underline hover:no-underline"
                        />
                      ),
                    }}
                  />
                </p>
              )}
            </div>
          )}
          <FormMessage error={job.actionError ?? status.error} />
        </SettingRow>

        <SetAsideRow reloadKey={status.finishedAt} />
        {moveMode.speciesDialog}

        <SettingRow
          label={t("settings.reimport.rescan.label")}
          description={t("settings.reimport.rescan.description")}
          control={
            <div className="flex items-center gap-2">
              {connectedVolumes.length > 0 && (
                <Select
                  variant="form"
                  aria-label={t("settings.reimport.rescan.ariaLabel")}
                  value={volumeId}
                  onChange={(e) => setVolumeId(e.target.value)}
                  disabled={busy}
                >
                  <option value="">{t("settings.reimport.rescan.mainLibrary")}</option>
                  {connectedVolumes.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </Select>
              )}
              <Button variant="secondary" size="sm" onClick={rescan} disabled={busy}>
                {t("settings.reimport.rescan.button")}
              </Button>
            </div>
          }
        />
      </SettingsGroup>
    </div>
  );
}
