import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { isPackSetupPending } from "@lifer/shared";
import { getPackDownloadState, subscribePackDownload } from "../lib/packDownloadStore";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { api, apiPath, ApiError, LIBRARY_FOLDER_UNAVAILABLE, type ApiResponse } from "../api/client";
import { errorMessage } from "../lib/errorMessage";
import { photosDeleted } from "../lib/resource";
import { mapWithConcurrency } from "../lib/concurrency";
import { dropThumb, fileThumb } from "../lib/fileThumb";
import { reportImportMatching } from "../lib/importMatching";
import { controlImportJob, refreshImportJobs, useImportJobs, type ImportJob } from "../lib/importJobs";
import RunningImports from "./RunningImports";
import { createMatchQueue, type MatchQueue, type Pace } from "../lib/matchQueue";
import { checkImportSpace, isDiskFullError, type ImportSpace } from "../lib/importSpace";
import ImportSpaceNotice from "./importReview/ImportSpaceNotice";
import {
  postUploadedFile,
  registerExternalJob,
  reportImportsRemoved,
  reportResultShownElsewhere,
  reportJobProgress,
  settleExternalJob,
  suggestSpeciesFromVideo,
} from "../lib/uploadQueue";
import { discardUpload, uploadFile } from "../lib/tusUpload";
import SpeciesPicker, { type SpeciesResult, type SuggestedSpecies } from "./SpeciesPicker";
import RegionBrowser from "./RegionBrowser";
import Lightbox from "./Lightbox";
import Menu, { MenuItem, MenuItems, MenuPanel } from "./Menu";
import { useDropdownMenu } from "../hooks/useDropdownMenu";
import { keepsSystemMenu, menuPoint, type Point } from "../lib/contextMenu";
import ImportReviewRow from "./importReview/ImportReviewRow";
import ImportPlaceGroups from "./importReview/ImportPlaceGroups";
import { groupImportRows, groupPlace, photoCount, type StagedPlace } from "./importReview/importGroups";
import { batchPairs, joinPairs, type PairFacts } from "./importReview/batchPairs";
import Tip from "./Tip";
import { useImportReview, type PercentBox, type ReviewRowBase } from "./importReview/useImportReview";
import ImportCompareView from "./importReview/ImportCompareView";
import ImportSkipped from "./importReview/ImportSkipped";
import KnownFiles from "./importReview/KnownFiles";
import RecentImportFolders from "./importReview/RecentImportFolders";
import { folderFileUrl, rememberSkipped, sortKnownFiles, type KnownFile, type SkipReason } from "../lib/knownFiles";
import { pickFoldersNative, pickImportFilesNative, type PickedFile } from "../lib/pickFolderNative";
import { useDeploymentMode } from "../hooks/useDeploymentMode";
import { skipKind, type SkipKind } from "./importReview/compareQueue";
import { isRawFile, VENDOR_RAW_EXTENSIONS } from "../lib/rawExtensions";
import { isBrowserDisplayable, isVideoFile, photoFormatOf, PHOTO_ACCEPT, VIDEO_ACCEPT } from "../lib/photoFormats";
import { timedProxyPairs, withProxies, type ClipTiming } from "../lib/videoProxies";
import {
  computeClientVectors,
  recordServerMatching,
  shouldMatchLocally,
  prepareLocalInference,
  useLocalInferenceReady,
} from "../lib/localInference";
import { useSettings } from "../hooks/useSettings";
import { useModes } from "../hooks/useModes";
import { useViewMode } from "../hooks/useViewMode";
import { FilingOffer } from "./FilingSummary";
import { isDefaultFiling } from "../lib/filingRules";
import { useRegions } from "../hooks/useRegions";
import { downloadedTaxaByCountry, usePackIndex } from "../lib/packIndex";
import Button from "./Button";
import FormMessage from "./FormMessage";
import FilePickArea from "./FilePickArea";
import ProgressBar from "./ProgressBar";
import { usePhotoName, useSpeciesName } from "../lib/speciesName";
import { useLatest } from "../hooks/useLatest";
import { useJobPoll } from "../hooks/useJobPoll";
import { useToast } from "../hooks/useToast";
import {
  commitImport,
  placeAssignments,
  resetUndoneRows,
  undoImports,
  type CommittedImport,
} from "../lib/importCommit";
import { formatNumber, metaLine } from "../lib/format";
import { useUndoLocation } from "../hooks/useSavedSpots";
import { folderName, outermostFolders, type CullMarksOption, type JobStatus } from "@lifer/shared";
import CullMarksChoice from "./importReview/CullMarksChoice";
import { isRejected, rejectedRowNote } from "../lib/cullInfo";
import { ignore } from "../lib/ignore";
import Switch from "./Switch";
import ImportEventCard from "./importReview/ImportEventCard";
import ImportTripNote, { type OfferedTrip } from "./importReview/ImportTripNote";
import { useImportEvents } from "./importReview/useImportEvents";
import ClearKnownFiles from "./importReview/ClearKnownFiles";
import ImportPickGrid from "./importReview/ImportPickGrid";
import { pickedFiles, pickItems, pickSession, savePickSession, type PickFile, type PickItem } from "../lib/pickSession";

// Shared with CollectionPage, so the last region picked in either place is the default in both.
const LAST_REGION_KEY = "lifer:lastRegionId";
// "Move photos into my library", remembered on this computer; off unless the user turns it on.
const MOVE_KEY = "lifer:import.moveOriginals";
// "Pick photos first", the same.
const PICK_KEY = "lifer:import.pickFirst";
// How often an import job's new files and checks are read while the page follows it.
const JOB_POLL_MS = 1000;
// Why an original stayed in its folder (sourceTrash.ts in the API).
const STAYED_WHY = {
  not_in_source_folder: "import.move.reasons.notInSourceFolder",
  in_library: "import.move.reasons.inLibrary",
  unreadable: "import.move.reasons.unreadable",
  no_library_copy: "import.move.reasons.noLibraryCopy",
  partner_stays: "import.move.reasons.partnerStays",
  trash_failed: "import.move.reasons.trashFailed",
  // Never sent: a dropped file, or one from the browser's picker, has no path on this computer.
  not_picked: "import.move.reasons.notPicked",
} as const;

// RAW and HEIC files often have an empty MIME type, so those match by extension.
const importable = (f: File) => photoFormatOf(f) != null || isRawFile(f.name) || isVideoFile(f);

// A RAW clip's proxy has its own upload, kept apart from the clip's.
const proxyKey = (key: string) => `${key}:proxy`;

// What /uploads/inspect found for a photo, or an import job's check of a folder's file.
type CheckResult = ApiResponse<"/uploads/inspect", "post">;
type JobFileResult = ApiResponse<"/imports/jobs/{id}/files">["files"][number];
// A row made from an import job's file, so its check comes from the job.
const isJobRow = (key: string) => key.startsWith("job:");
// Job rows being imported, kept across the page's visits: coming back mid-upload leaves them to
// the upload, and takes back any that doesn't go in. They stay in their job until imported.
const importingJobRows = new Set<string>();
const notImported = new Set<(keys: string[]) => void>();

// Species suggestions are one-click only; nothing is ever assigned automatically.
type RowStatus = "pending" | "ready" | "uploading" | "done" | "error";

interface ImportRow extends ReviewRowBase {
  file: File;
  previewUrl: string;
  status: RowStatus;
  captureId?: string;
  error?: string;
  /** Browsers can't render RAW, TIFF, HEIC, AVIF, JPEG 2000 or JPEG XL (previewFromServer), so
   *  rawPreviewUrl holds the JPEG preview from /uploads/inspect. `undefined` = not checked yet,
   *  `null` = the file has none. */
  isRaw?: boolean;
  previewFromServer?: boolean;
  rawPreviewUrl?: string | null;
  /** A small copy for the list (lib/fileThumb.ts): a 45 MP photo decoded at full size in every
   *  line made each change to the list take seconds. The large ones are for the full view only. */
  thumbUrl?: string | null;
  /** The finished resumable upload of this file; the check and the import both use it. */
  uploadId?: string | null;
  /** 0..1 while this file's upload is in flight. */
  uploadProgress?: number | null;
  /** The upload itself failed before import (too large for the server, connection lost). */
  uploadError?: string;
  /** The server's kept copy of a video from the species check (see uploadQueue.ts postUploadedFile). */
  stagedId?: string | null;
  /** Imports via /uploads/video and gets suggestions from sampled frames; no duplicate check. */
  isVideo?: boolean;
  /** A RAW clip's proxy from the same import (the camera's MP4 or MOV of the clip): its frames
   *  give the suggestions, picture and playable copy. */
  proxy?: File;
  /** A video's start time and length from the check, which pair a RAW clip with a proxy named otherwise. */
  clip?: ClipTiming | null;
  /** From /uploads/inspect: the animal's box in percent of the preview, when matching found it. */
  subject?: { x: number; y: number; w: number; h: number } | null;
  /** The automatic suggestions, kept while the user's chosen animal (chosenBox) has its own. */
  autoSuggestions?: SuggestedSpecies[];
  /** The rows (this one and its burst) that took the same chosen animal, reset together. */
  chosenWith?: string[];
  /** From /uploads/inspect: the camera's GPS point, the region holding it and the nearest town. */
  gps?: { lat: number; lon: number; regionId: string | null; town?: string | null } | null;
  /** From /uploads/inspect: the camera's own clock, for grouping. */
  cameraTime?: string | null;
  /** From /uploads/inspect: the capture time and version evidence, which pair a RAW with its edit. */
  takenAt?: string | null;
  versionEvidence?: { documentId: string | null; press: string | null } | null;
  /** The region this row's suggestions were last ranked for. */
  inspectedRegion?: string | null;
  /** Chosen on the import screen and applied after the import (staged, not sent with it). */
  place?: StagedPlace | null;
  /** Free-text place label, sent with the import as the photo's Location. */
  label?: string;
  /** A trip the user added these photos to on this screen, ahead of the batch's own. */
  tripId?: string | null;
  /** Why the original stayed in its folder after the import, in plain words. */
  moveNote?: string;
}

function uniqueCaptures(all: CommittedImport[]): CommittedImport[] {
  const seen = new Set<string>();
  return all.filter((c) => !seen.has(c.captureId) && !!seen.add(c.captureId));
}

// What pairs a checked file with another of the import; a file already matched to the library
// keeps that match instead.
function pairFacts(r: ImportRow): PairFacts[] {
  if (r.isVideo || r.takenAt === undefined || r.possibleDuplicate || r.rawMatch || r.editedVersionOf) return [];
  return [
    {
      key: r.key,
      name: r.file.name,
      isRaw: !!r.isRaw,
      takenAt: r.takenAt,
      documentId: r.versionEvidence?.documentId ?? null,
      press: r.versionEvidence?.press ?? null,
    },
  ];
}

const UPLOAD_CONCURRENCY = 2;
// Photos matched past the lowest one on screen; the rest wait until the person scrolls near.
const MATCH_AHEAD = 60;
// Files named in the "can't import" message; the rest are counted.
const UNSUPPORTED_NAMES_SHOWN = 5;
// While importing, free space is checked again after this many photos.
const SPACE_CHECK_EVERY = 10;

interface LineActions {
  preview: (key: string) => void;
  remove: (key: string) => void;
  toggle: (key: string) => void;
  focus: (key: string | null) => void;
  draft: (key: string) => string;
  setDraft: (key: string, text: string) => void;
  pick: (key: string, species: SpeciesResult) => void;
  dismiss: (key: string, warning: "possibleDuplicate" | "notWildlife" | "maybeNotWildlife") => void;
  compare: (key: string, speciesId?: string) => void;
  noAnimal: (key: string) => void;
}

interface LineProps {
  row: ImportRow;
  place: ReactNode;
  thumb: string | null;
  selected: boolean;
  focused: boolean;
  isActive: boolean;
  highlightIndex: number;
  regionId: string | null;
  presetSpecies?: SpeciesResult;
  cullOption: CullMarksOption;
  actions: RefObject<LineActions>;
}

// One review line. Confirming a photo changes one or two rows, so the others skip rendering:
// rows keep their identity until they change, and handlers go through `actions`. The place button
// only depends on the row and whether it's the active one.
const sameLine = (a: LineProps, b: LineProps) =>
  a.row === b.row &&
  a.thumb === b.thumb &&
  a.selected === b.selected &&
  a.focused === b.focused &&
  a.isActive === b.isActive &&
  (!a.isActive || a.highlightIndex === b.highlightIndex) &&
  a.regionId === b.regionId &&
  a.presetSpecies === b.presetSpecies &&
  a.cullOption === b.cullOption &&
  !a.place === !b.place;

const ReviewLine = memo(function ReviewLine({
  row,
  place,
  thumb,
  selected,
  focused,
  isActive,
  highlightIndex,
  regionId,
  presetSpecies,
  cullOption,
  actions,
}: LineProps) {
  const { t } = useTranslation();
  const wildlife = useModes().includes("wildlife");
  const key = row.key;
  return (
    <ImportReviewRow
      row={row}
      name={row.file.name}
      preview={
        // raw-control: the row's preview opens it full size, from the keyboard too.
        <button
          type="button"
          aria-label={row.file.name}
          onClick={() => actions.current.preview(key)}
          className="shrink-0 rounded-badge focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {!thumb && (!row.isVideo || row.previewFromServer) ? (
            // Until its small picture is made, or for good if the file has none.
            <span className="flex h-14 w-14 items-center justify-center rounded-badge bg-surface-muted text-footnote font-medium uppercase text-muted">
              {row.isRaw ? "RAW" : (photoFormatOf(row.file) ?? t("import.rows.photoFormatUnknown"))}
            </span>
          ) : row.isVideo && !row.previewFromServer ? (
            // Metadata only, so a folder of clips doesn't load them all; seeking past 0 once it's in
            // forces a first frame to paint.
            <video
              src={row.previewUrl}
              muted
              preload="metadata"
              onLoadedMetadata={(e) => {
                e.currentTarget.currentTime = 0.1;
              }}
              className="block h-14 w-14 rounded-badge object-cover"
            />
          ) : (
            // Only near the screen: a folder of thousands would hold up the page's other requests.
            <img src={thumb!} alt="" loading="lazy" className="block h-14 w-14 rounded-badge object-cover" />
          )}
        </button>
      }
      status={
        <>
          {row.uploadProgress != null && (
            <ProgressBar
              value={row.uploadProgress}
              size="xs"
              label={t("import.rows.uploadingFile", { name: row.file.name })}
              className="w-16"
            />
          )}
          {place}
          <span className="text-footnote text-muted">
            {row.status === "done"
              ? row.moveNote
                ? `${t("import.rows.imported")} ${row.moveNote}`
                : t("import.rows.imported")
              : row.status === "error"
                ? row.error
                : row.status === "uploading"
                  ? t("import.rows.uploading")
                  : (row.uploadError ?? rejectedRowNote(row, cullOption) ?? "")}
          </span>
        </>
      }
      removable={row.status !== "uploading" && row.status !== "done"}
      onRemove={() => actions.current.remove(key)}
      removeLabel={row.isVideo ? t("import.rows.removeVideo") : t("import.rows.removePhoto")}
      selected={selected}
      onToggleSelected={() => actions.current.toggle(key)}
      focused={focused}
      onFocus={() => actions.current.focus(key)}
      onCancelPick={() => actions.current.focus(null)}
      draft={{ get: () => actions.current.draft(key), set: (text) => actions.current.setDraft(key, text) }}
      regionId={regionId}
      onPick={(r) => actions.current.pick(key, r)}
      presetSpecies={presetSpecies}
      wildlife={wildlife}
      isActive={isActive}
      highlightIndex={highlightIndex}
      onDismissWarning={(warning) => actions.current.dismiss(key, warning)}
      onCompare={(speciesId) => actions.current.compare(key, speciesId)}
      onNoAnimal={() => actions.current.noAnimal(key)}
    />
  );
}, sameLine);

/** The element that scrolls `el` (the page's own scroller in the sidebar layout), else the window. */
function scrollParentOf(el: Element): Element | Window {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if ((overflowY === "auto" || overflowY === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return window;
}

// Batch import: drop files, assign a species to each (or bulk-assign a selection), then import.
// Used by BulkImportPage, TripDetailPage and AlbumDetailPage; tripId/albumId go straight to /uploads.
// How long Import waits for files still being checked before going ahead without their answer.
const INSPECT_WAIT_MS = 60_000;

export default function PhotoImportRows({
  tripId,
  albumId,
  onImported,
  onImportStarted,
  suggestedRegionId,
  presetSpecies,
  volumeId,
  actionsTarget,
  scope,
  drop,
}: {
  tripId?: string;
  /** Files and folders dropped outside the rows (a species card): added once per new object. */
  drop?: { files: File[]; folders: string[] };
  /** Which folder imports and pick grid this follows; its trip or album when unset. */
  scope?: string;
  /** A dialog's footer: the Import button goes there instead of above the rows. */
  actionsTarget?: HTMLElement | null;
  /** Started from a species page: every photo starts as this species, with a different match
   *  offered on its row rather than chosen. */
  presetSpecies?: SpeciesResult;
  /** A registered drive to save into, or unset for the main library (VolumeDestinationPicker). */
  volumeId?: string;
  /** The batch's trip's region, offered first in the region picker. */
  suggestedRegionId?: string | null;
  /** Links each new capture into this album. Unlike tripId, it never changes where files are stored. */
  albumId?: string;
  onImported?: () => void;
  /** Called once the uploads have started, with whether that covers every row here and the
   *  batch's region. Uploads continue in the background if the page is left. */
  onImportStarted?: (everyRowIncluded: boolean, regionId: string | null) => void;
}) {
  const { t } = useTranslation();
  const speciesName = useSpeciesName();
  const photoName = usePhotoName();
  const [rawRows, setRows] = useState<ImportRow[]>([]);
  // A RAW and its edit in this import are one photo: they show and act as one (batchPairs.ts).
  const pairs = useMemo(() => batchPairs(rawRows.flatMap(pairFacts)), [rawRows]);
  const rows = useMemo(
    () =>
      joinPairs(rawRows, pairs, (r) => r.file.name).map((r): ImportRow => {
        // Its species went with the upload, so the review leaves it be (useImportReview).
        const locked = r.status === "uploading" || r.status === "done";
        // An unchanged row stays the same object, so its memoised line doesn't render again.
        return !!r.locked === locked ? r : { ...r, locked };
      }),
    [rawRows, pairs],
  );
  const [importing, setImporting] = useState(false);
  const [lastBatch, setLastBatch] = useState<CommittedImport[]>([]);
  // Free space on the drives an import writes to (lib/importSpace.ts): tight checks and imports
  // one photo at a time, critical pauses until Continue finds room.
  const [space, setSpace] = useState<ImportSpace | null>(null);
  const [paused, setPaused] = useState<{ imported: number; total: number } | null>(null);
  // Rows added while the drive was too full to check them, checked on Continue.
  const uncheckedRef = useRef<ImportRow[]>([]);
  const toast = useToast();
  // The import's places are one step in the shared location history (POST /captures/location/undo).
  const undoPlaces = useUndoLocation(() => onImported?.());
  const navigate = useNavigate();
  // Row previews are local blob URLs, so the lightbox needs no fetch.
  // The previewed photo, by its row key: rows above it can come and go without the preview switching photos.
  const [previewKey, setPreviewKey] = useState<string | null>(null);

  // One upload per row, shared by the check and the import so the file is sent once.
  const uploadsRef = useRef(new Map<string, Promise<string>>());
  // Each row's latest check: changing region re-checks every row, and an older check's answer
  // arriving last mustn't replace the new region's.
  const inspectGenerations = useRef(new Map<string, number>());
  const startInspect = (key: string) => {
    const gen = (inspectGenerations.current.get(key) ?? 0) + 1;
    inspectGenerations.current.set(key, gen);
    return () => inspectGenerations.current.get(key) === gen;
  };
  const uploadAbortsRef = useRef(new Map<string, AbortController>());
  // Banner job per importing row, so an upload still in flight at import time shows its bytes there.
  const rowJobsRef = useRef(new Map<string, string>());
  // Set synchronously in importAll: rowsRef can lag a render behind when the page navigates away.
  const importingKeysRef = useRef(new Set<string>());
  const progressPctRef = useRef(new Map<string, number>());

  function setRowProgress(key: string, sent: number, total: number) {
    const jobId = rowJobsRef.current.get(key);
    if (jobId) reportJobProgress(jobId, sent, total);
    // Whole-percent steps only: tus reports progress many times a second.
    const pct = total > 0 ? Math.floor((sent / total) * 100) : 0;
    if (progressPctRef.current.get(key) === pct) return;
    progressPctRef.current.set(key, pct);
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, uploadProgress: pct >= 100 ? null : pct / 100 } : r)));
  }

  function ensureUploaded(key: string, file: File): Promise<string> {
    const existing = uploadsRef.current.get(key);
    if (existing) return existing;
    const controller = new AbortController();
    uploadAbortsRef.current.set(key, controller);
    // A folder's file is copied by the local API, never sent through the page.
    const path = pathsRef.current.get(file);
    const promise = (
      path
        ? api.post("/uploads/source-folders/stage", { path }).then((r) => r.uploadId)
        : uploadFile(file, {
            signal: controller.signal,
            onProgress: (sent, total) => setRowProgress(key, sent, total),
          })
    )
      .then((uploadId) => {
        setRows((prev) =>
          prev.map((r) => (r.key === key ? { ...r, uploadId, uploadProgress: null, uploadError: undefined } : r)),
        );
        return uploadId;
      })
      .catch((err: unknown) => {
        uploadsRef.current.delete(key);
        if (!controller.signal.aborted) {
          const uploadError = errorMessage(err, t("import.rows.uploadFailed"));
          setRows((prev) => prev.map((r) => (r.key === key ? { ...r, uploadProgress: null, uploadError } : r)));
        }
        throw err;
      })
      .finally(() => {
        uploadAbortsRef.current.delete(key);
        progressPctRef.current.delete(key);
      });
    uploadsRef.current.set(key, promise);
    return promise;
  }

  // Stops (or deletes on the server) the upload of a row that will never be imported.
  function dropUpload(key: string, uploadId: string | null | undefined) {
    uploadAbortsRef.current.get(key)?.abort();
    uploadsRef.current.delete(key);
    if (uploadId) discardUpload(uploadId);
  }

  // Blob URLs outlive the component, so revoke whatever rows remain on unmount. Uploads of rows
  // not being imported stop too; the importing ones carry on in the background.
  const rowsRef = useLatest(rows);
  useEffect(() => {
    // The same Set for the component's life (importAll adds to it), so it's safe to hold here.
    const importingKeys = importingKeysRef.current;
    return () => {
      // eslint-disable-next-line react-hooks/exhaustive-deps -- a latest-value ref, not a DOM node: the rows left at unmount are the ones to clean up
      for (const row of rowsRef.current) {
        releasePictures(row);
        if (!importingKeys.has(row.key) && !row.captureId) dropUpload(row.key, row.uploadId);
      }
    };
  }, [rowsRef]);

  // A folder's files are known by path (pathFile), so their sizes come from the folder's scan.
  const sizesRef = useRef(new WeakMap<File, number>());
  const sizeOf = (f: File) => sizesRef.current.get(f) ?? f.size;
  // For the photos not imported yet, plus `adding` (rows about to appear).
  async function refreshSpace(adding: File[] = []): Promise<ImportSpace> {
    const added = new Set(adding);
    const left = [...rowsRef.current.flatMap((r) => (r.captureId || added.has(r.file) ? [] : [r.file])), ...adding];
    const next = await checkImportSpace(
      left.length,
      left.reduce((n, f) => n + sizeOf(f), 0),
    );
    setSpace(next);
    return next;
  }

  // Suggestions are skipped entirely (not just hidden) unless the setting is on.
  const { settings } = useSettings();
  // With Wildlife off nothing is a species to pick: every photo goes in as General.
  const modes = useModes();
  const generalOn = modes.includes("general");
  const generalOnly = generalOn && !modes.includes("wildlife");
  const suggestEnabled = !generalOnly && (settings?.speciesSuggestEnabled ?? false);
  // Folders picked while filing is still the default: offer to keep the way they're organized.
  const [filingOffer, setFilingOffer] = useState<string[] | null>(null);

  // Region narrows the suggestion candidates. The batch's is the fallback: a row's place, camera
  // GPS or group goes first (rowRegions below).
  const [regionId, setRegionId] = useState<string | null>(() => localStorage.getItem(LAST_REGION_KEY));
  // The last batch's region stays a quick pick after switching away from it.
  const [lastRegionId] = useState(regionId);
  // With no last-used region, start on the first downloaded country so suggestions work right away.
  const { regions } = useRegions();
  const { packs } = usePackIndex();
  const firstCountryId = useMemo(() => {
    const name = packs ? downloadedTaxaByCountry(packs).keys().next().value : undefined;
    return (name && regions?.find((r) => r.name === name)?.id) || null;
  }, [packs, regions]);
  // Once only, so clearing the region by hand afterwards sticks.
  const fallbackApplied = useRef(false);
  const selectRegionRef = useLatest(selectRegion);
  useEffect(() => {
    if (regionId || !firstCountryId || fallbackApplied.current) return;
    fallbackApplied.current = true;
    selectRegionRef.current(firstCountryId);
  }, [regionId, firstCountryId, selectRegionRef]);

  // What to do with photos a culling app rejected (read from each file's own metadata by
  // /uploads/inspect). Skipping them is the default.
  const [cullOption, setCullOption] = useState<CullMarksOption>("skip");
  const skipsRow = (r: ImportRow) => cullOption === "skip" && isRejected(r);

  // In the desktop app connected to a server, photos can be matched on this computer instead.
  const localMatching = useLocalInferenceReady();
  useEffect(() => prepareLocalInference(), []);

  // Loads the models and this region's candidate set before the first photo arrives. Best-effort.
  useEffect(() => {
    if (!suggestEnabled || !regionId) return;
    const timer = setTimeout(() => {
      api.post("/species/matching/warm", { regionId }).catch(ignore("Couldn't warm up species matching"));
    }, 400);
    return () => clearTimeout(timer);
  }, [suggestEnabled, regionId]);

  // Species matching and the species themselves download by themselves after setup. Photos added
  // before they're ready are checked again the moment they finish; a job checks its own again.
  const modelJob = useJobPoll<JobStatus & { downloaded?: boolean }>("/settings/embedding-model/status", {
    intervalMs: 3000,
    idleIntervalMs: 15000,
  });
  const packSetupPending = useSyncExternalStore(subscribePackDownload, () =>
    isPackSetupPending(getPackDownloadState().status),
  );
  const matchingDownloading = suggestEnabled && (!!modelJob.status?.running || packSetupPending);
  const matchingPercent =
    modelJob.status?.running && modelJob.status.totalBytes
      ? Math.min(99, Math.round(((modelJob.status.downloadedBytes ?? 0) / modelJob.status.totalBytes) * 100))
      : null;
  const wasDownloading = useRef(false);
  useEffect(() => {
    const finished = wasDownloading.current && !matchingDownloading;
    wasDownloading.current = matchingDownloading;
    if (!finished || !suggestEnabled) return;
    // Forgetting their region makes the re-check effect below rank them again.
    const waiting = new Set(
      rowsRef.current
        .filter(
          (r) =>
            !r.captureId &&
            !r.speciesId &&
            !r.isInspecting &&
            !isJobRow(r.key) &&
            (r.waitingForSpecies || r.suggestions.length === 0),
        )
        .map((r) => r.key),
    );
    setRows((prev) => prev.map((r) => (waiting.has(r.key) ? { ...r, inspectedRegion: null } : r)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the download finishing re-checks
  }, [matchingDownloading]);

  // Rows whose region falls back to the batch's are re-checked by the effect below.
  function selectRegion(id: string | null) {
    setRegionId(id);
    if (id) localStorage.setItem(LAST_REGION_KEY, id);
    else localStorage.removeItem(LAST_REGION_KEY);
  }

  // Importing a folder again: files the library already has (imported, or left out before) never
  // become rows, so they're never uploaded or checked. One line counts them (KnownFiles).
  const [known, setKnown] = useState<KnownFile[]>([]);
  const [freshCount, setFreshCount] = useState(0);
  const [editedCount, setEditedCount] = useState(0);
  const [checking, setChecking] = useState<{ done: number; total: number } | null>(null);
  const fingerprintsRef = useRef(new WeakMap<File, string>());
  // Where a file read from a folder on this computer is, so it can be moved once imported.
  const pathsRef = useRef(new WeakMap<File, string>());
  // A file in a folder on this computer, known by its path: nothing of it is read here (the local
  // API reads, checks and copies it), so a folder of 45 MP RAWs never passes through the page.
  function pathFile(entry: { path: string; name: string; mtimeMs: number; size?: number }): File {
    const file = new File([], entry.name, { lastModified: entry.mtimeMs });
    pathsRef.current.set(file, entry.path);
    if (entry.size != null) sizesRef.current.set(file, entry.size);
    return file;
  }

  // Small list pictures arrive a few at a time; one update takes them all.
  const thumbBatch = useRef(new Map<string, string | null>());
  const thumbTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(thumbTimer.current), []);
  function queueThumb(key: string, url: string | null) {
    thumbBatch.current.set(key, url);
    if (thumbBatch.current.size > 1) return;
    thumbTimer.current = setTimeout(() => {
      const batch = thumbBatch.current;
      thumbBatch.current = new Map();
      setRows((prev) => prev.map((r) => (batch.has(r.key) ? { ...r, thumbUrl: batch.get(r.key) } : r)));
    }, 150);
  }
  // The check's preview of a RAW or HEIC, kept as a blob (not a long data URL in every update)
  // with its small copy made once.
  const bigPreviews = useRef(new Map<string, { blob: Blob; url: string }>());
  function keepPreview(key: string, dataUrl: string): string {
    const have = bigPreviews.current.get(key);
    if (have) return have.url;
    const bytes = Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), (c) => c.charCodeAt(0));
    const blob = new Blob([bytes], { type: "image/jpeg" });
    const url = URL.createObjectURL(blob);
    bigPreviews.current.set(key, { blob, url });
    void fileThumb(blob).then((u) => queueThumb(key, u));
    return url;
  }
  function releasePictures(row: ImportRow) {
    if (row.previewUrl.startsWith("blob:")) URL.revokeObjectURL(row.previewUrl);
    dropThumb(row.file);
    const big = bigPreviews.current.get(row.key);
    if (big) {
      URL.revokeObjectURL(big.url);
      dropThumb(big.blob);
      bigPreviews.current.delete(row.key);
    }
  }
  // Rows arrive once the files are sorted, so they use the settings and region as they are then.
  const addRowsLatest = useLatest((files: File[]) => addRows(files));
  const removedFilesRef = useRef<File[]>([]);

  // Files picked or dropped one by one that Lifer can't import, named so none vanishes silently.
  const [unsupported, setUnsupported] = useState<string[]>([]);

  // Pick photos first: new photos wait in a grid (ImportPickGrid) until chosen, and only those are
  // matched. The grid and its ticks last the session, per place the import was started from.
  const [pickFirst, setPickFirst] = useState(() => {
    try {
      return localStorage.getItem(PICK_KEY) === "1";
    } catch {
      return false;
    }
  });
  function choosePickFirst(on: boolean) {
    setPickFirst(on);
    try {
      localStorage.setItem(PICK_KEY, on ? "1" : "0");
    } catch {
      // Not remembered this time; the switch still applies now.
    }
    // Off hides the grid; its photos and ticks wait, unmatched, for the switch to come back on.
    const waiting = pick.items.length;
    if (!on && waiting > 0)
      toast.show(t("import.pick.hidden", { count: waiting, formatted: formatNumber(waiting) }), {
        actions: [{ label: t("common.undo"), onClick: () => choosePickFirst(true) }],
      });
  }
  const pickScope = scope ?? tripId ?? albumId ?? "import";
  const [pick, setPick] = useState(() => pickSession(pickScope));
  useEffect(() => savePickSession(pickScope, pick), [pickScope, pick]);
  const pickFirstRef = useLatest(pickFirst);
  const addToPick = useLatest((files: PickFile[]) => {
    if (files.length === 0) return;
    setPick((prev) => {
      const have = new Set(pickedFiles(prev.items).map((f) => f.path ?? f.file));
      const added = files.filter((f) => !have.has(f.path ?? f.file));
      return { ...prev, items: pickItems([...pickedFiles(prev.items), ...added]) };
    });
  });
  // Matched photos leave the grid for the review list; the rest stay as they were.
  async function matchPicked(items: PickItem[]) {
    forgetPicked(items);
    const keys = new Set(items.map((i) => i.key));
    setPick((prev) => ({
      items: prev.items.filter((i) => !keys.has(i.key)),
      selected: new Set([...prev.selected].filter((k) => !keys.has(k))),
    }));
    const files = pickedFiles(items).map((p) => {
      const file = p.file ?? pathFile({ path: p.path!, name: p.name, mtimeMs: p.mtimeMs });
      if (p.fingerprint) fingerprintsRef.current.set(file, p.fingerprint);
      return file;
    });
    setFreshCount((n) => n + files.length);
    addRowsLatest.current(files);
  }

  function addFiles(fileList: FileList | File[], fromFolder = false) {
    // Anything the server wouldn't take is left out: named when picked, quietly for a folder's
    // sidecars and the like.
    const all = Array.from(fileList);
    const files = all.filter(importable);
    if (!fromFolder) setUnsupported(all.filter((f) => !importable(f)).map((f) => f.name));
    let done = 0;
    void sortKnownFiles(files, (fresh, old) => {
      for (const f of fresh) if (f.fingerprint) fingerprintsRef.current.set(f.file, f.fingerprint);
      for (const k of old) if (k.file) fingerprintsRef.current.set(k.file, k.fingerprint);
      if (pickFirstRef.current) {
        addToPick.current(
          fresh.map((f) => ({
            name: f.file.name,
            path: pathsRef.current.get(f.file) ?? null,
            file: f.file,
            mtimeMs: f.file.lastModified,
            fingerprint: f.fingerprint,
          })),
        );
        if (old.length > 0) setKnown((prev) => [...prev, ...old]);
        done += fresh.length + old.length;
        setChecking(done < files.length ? { done, total: files.length } : null);
        return;
      }
      addRowsLatest.current(fresh.map((f) => f.file));
      setFreshCount((n) => n + fresh.length);
      if (old.length > 0) setKnown((prev) => [...prev, ...old]);
      done += fresh.length + old.length;
      setChecking(done < files.length ? { done, total: files.length } : null);
    });
  }

  // Desktop: a folder by its path, read by the local API, so it can be offered again later
  // (RecentImportFolders). Its new files are fetched and queued like picked ones.
  const desktop = useDeploymentMode() === "desktop";
  const [moveOriginals, setMoveOriginals] = useState(() => {
    try {
      return localStorage.getItem(MOVE_KEY) === "1";
    } catch {
      return false;
    }
  });
  function chooseMove(on: boolean) {
    setMoveOriginals(on);
    try {
      localStorage.setItem(MOVE_KEY, on ? "1" : "0");
    } catch {
      // Not remembered this time; the switch still applies to this import.
    }
  }
  // Only the desktop app's local API can reach the files where they are.
  const moving = desktop && moveOriginals;
  // Desktop folders are read by import jobs on the local API (lib/importJobs.ts): each lists its
  // folder and checks its photos wherever the person goes, and this page builds the folder's rows
  // from what it found, again after a reload. Several run at once.
  const jobScope = presetSpecies ? `species:${presetSpecies.id}` : pickScope;
  function importFolders(picked: string[]) {
    const paths = outermostFolders(picked);
    if (settings?.filingRules && isDefaultFiling(settings.filingRules)) setFilingOffer(paths);
    void (async () => {
      const started: string[] = [];
      for (const path of paths) {
        try {
          await api.post("/imports/jobs/folder", {
            path,
            regionId: batchRegionRef.current,
            pickFirst: pickFirstRef.current,
            scope: jobScope,
          });
          started.push(path);
          void refreshImportJobs();
        } catch (err) {
          // One of several gone (its drive unplugged): noted, and the rest carry on.
          toast.error(
            paths.length > 1
              ? t("import.recentFolders.skipped", { name: folderName(path) })
              : errorMessage(err, t("import.recentFolders.readFailed")),
          );
        }
      }
      // Offered again together under Recent folders.
      if (started.length > 1)
        void api
          .post("/uploads/source-folders/sets", { paths: started })
          .catch(ignore("Couldn't remember the folders"));
    })();
  }

  // The ref keeps a drop from being added twice when effects rerun.
  const appliedDrop = useRef<typeof drop>(undefined);
  useEffect(() => {
    if (!drop || appliedDrop.current === drop) return;
    appliedDrop.current = drop;
    if (drop.files.length > 0) addFiles(drop.files);
    if (desktop && drop.folders.length > 0) importFolders(drop.folders);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new drop adds anything
  }, [drop]);

  const allJobs = useImportJobs();
  const pageJobs = useMemo(
    () => allJobs.filter((j) => j.kind === "folder" && j.scope === jobScope),
    [allJobs, jobScope],
  );
  const pageJobsRef = useLatest(pageJobs);
  // Per job: how far its files were read, and the row each file became (null: not a row).
  const followed = useRef(new Map<string, { after: string; rows: Map<number, string | null> }>());
  // A job's row: its file, to forget once imported or removed and to put on-screen ones first.
  const jobFiles = useRef(new Map<string, { jobId: string; idx: number; path: string }>());

  async function readJobs(): Promise<void> {
    const current = new Set(pageJobsRef.current.map((j) => j.id));
    for (const id of [...followed.current.keys()]) if (!current.has(id)) dropJob(id);
    for (const job of pageJobsRef.current) {
      let f = followed.current.get(job.id);
      if (!f) followed.current.set(job.id, (f = { after: "0", rows: new Map() }));
      for (;;) {
        const res = await api.get(apiPath("/imports/jobs/{id}/files", { id: job.id }, { after: f.after }));
        if (followed.current.get(job.id) !== f) return;
        if (res.gone) {
          dropJob(job.id);
          break;
        }
        takeJobFiles(job, f.rows, res.files);
        f.after = res.version;
        if (!res.more) break;
      }
      // Nothing for it to check (all known): its files are listed here now. One with photos still
      // in the pick grid stays, so a reload rebuilds the grid.
      if (job.state === "done" && job.total === 0 && ![...jobFiles.current.values()].some((j) => j.jobId === job.id)) {
        followed.current.delete(job.id);
        void controlImportJob(job.id, "cancel").catch(ignore("Couldn't clear an import"));
      }
    }
  }
  const readJobsRef = useLatest(readJobs);
  const following = desktop && pageJobs.length > 0;
  useEffect(() => {
    if (!following) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      await readJobsRef.current().catch(ignore("Couldn't read an import's photos"));
      if (live) timer = setTimeout(() => void tick(), JOB_POLL_MS);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [following, readJobsRef]);

  // Files an earlier visit is importing: listed here only if that import doesn't take them.
  const parked = useRef(new Map<string, { job: ImportJob; file: JobFileResult }>());
  const takeBack = useLatest((keys: string[]) => {
    for (const k of keys) {
      const p = parked.current.get(k);
      parked.current.delete(k);
      const f = p && followed.current.get(p.job.id);
      if (f) takeJobFiles(p.job, f.rows, [p.file]);
    }
  });
  useEffect(() => {
    const listen = (keys: string[]) => takeBack.current(keys);
    notImported.add(listen);
    return () => void notImported.delete(listen);
  }, [takeBack]);

  function takeJobFiles(job: ImportJob, rowOf: Map<number, string | null>, files: JobFileResult[]) {
    const fresh: File[] = [];
    const keys = new Map<File, string>();
    const old: KnownFile[] = [];
    const toPick: PickFile[] = [];
    let edited = 0;
    const checks = new Map<
      string,
      { res: CheckResult & { region?: string | null; failed?: boolean }; quick: boolean }
    >();
    for (const file of files) {
      let key = rowOf.get(file.idx);
      if (key === undefined) {
        key = null;
        if (file.status !== "new") {
          if (file.fingerprint)
            old.push({
              name: file.name,
              fingerprint: file.fingerprint,
              status: file.status,
              file: null,
              path: file.path,
              match: file.match as KnownFile["match"],
            });
        } else if (!file.wanted) {
          jobFiles.current.set(pickKey(file.path), { jobId: job.id, idx: file.idx, path: file.path });
          toPick.push({
            name: file.name,
            path: file.path,
            file: null,
            mtimeMs: file.mtimeMs,
            fingerprint: file.fingerprint,
          });
        } else if (importingJobRows.has(`job:${job.id}:${file.idx}`)) {
          parked.current.set(`job:${job.id}:${file.idx}`, { job, file });
          continue;
        } else {
          const pf = pathFile(file);
          if (file.fingerprint) fingerprintsRef.current.set(pf, file.fingerprint);
          key = `job:${job.id}:${file.idx}`;
          keys.set(pf, key);
          fresh.push(pf);
          if (file.edited) edited++;
          jobFiles.current.set(key, { jobId: job.id, idx: file.idx, path: file.path });
        }
        rowOf.set(file.idx, key);
      }
      const res = file.result ?? file.quick;
      if (key && res) checks.set(key, { res: res as CheckResult, quick: !file.result });
    }
    if (old.length > 0) setKnown((prev) => [...prev, ...old]);
    if (toPick.length > 0) addToPick.current(toPick);
    if (fresh.length > 0) {
      setFreshCount((n) => n + fresh.length);
      setEditedCount((n) => n + edited);
      addRows(fresh, keys);
    }
    if (checks.size === 0) return;
    setRows((prev) =>
      prev.map((r) => {
        const c = checks.get(r.key);
        if (!c || r.status === "uploading" || r.status === "done") return r;
        if (c.res.failed) return r.isInspecting ? { ...r, isInspecting: false } : r;
        // Checked by this page since (for another region): only a burst's pooled ranking is taken.
        if (!r.isInspecting)
          return c.quick || r.chosenBox || r.inspectedRegion !== c.res.region
            ? r
            : { ...r, suggestions: c.res.suggestions, waitingForSpecies: c.res.waitingForSpecies ?? false };
        return checkedRow(r, c.res, c.quick, c.res.region ?? null, r.rawPreviewUrl);
      }),
    );
  }

  // Cancelled or cleared: its rows not imported go with it (not remembered as left out).
  function dropJob(id: string) {
    const f = followed.current.get(id);
    followed.current.delete(id);
    if (!f) return;
    const keys = new Set([...f.rows.values()].filter((k): k is string => !!k));
    const gone = rowsRef.current.filter((r) => keys.has(r.key) && r.status !== "uploading" && r.status !== "done");
    if (gone.length === 0) return;
    const goneKeys = new Set(gone.map((r) => r.key));
    gone.forEach(releasePictures);
    matchQueue.remove([...goneKeys]);
    for (const k of goneKeys) {
      jobFiles.current.delete(k);
      review.forgetRow(k);
    }
    setRows((prev) => prev.filter((r) => !goneKeys.has(r.key)));
    setFreshCount((n) => Math.max(0, n - gone.length));
  }

  // Imported or removed here: out of its job, so a reload doesn't bring it back.
  const forgetting = useRef(new Map<string, number[]>());
  function forgetJobFile(key: string) {
    const file = jobFiles.current.get(key);
    if (!file) return;
    jobFiles.current.delete(key);
    // The page's now: a cancelled job leaves it be.
    followed.current.get(file.jobId)?.rows.set(file.idx, null);
    const list = forgetting.current.get(file.jobId) ?? [];
    if (list.push(file.idx) > 1) return;
    forgetting.current.set(file.jobId, list);
    queueMicrotask(() => {
      forgetting.current.delete(file.jobId);
      void api
        .post(apiPath("/imports/jobs/{id}/forget", { id: file.jobId }), { idx: list })
        .catch(ignore("Couldn't update an import"));
    });
  }

  const pickKey = (path: string) => `pick:${path}`;
  function forgetPicked(items: PickItem[]) {
    for (const f of pickedFiles(items)) if (f.path) forgetJobFile(pickKey(f.path));
  }

  // What's on screen goes first in the jobs too, matched for the batch's region.
  const focusTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastFocus = useRef("");
  function focusJobs(keys: string[]) {
    if (followed.current.size === 0) return;
    const paths = keys.flatMap((k) => jobFiles.current.get(k)?.path ?? []).slice(0, 200);
    const sent = JSON.stringify([paths, batchRegionRef.current]);
    if (sent === lastFocus.current) return;
    clearTimeout(focusTimer.current);
    focusTimer.current = setTimeout(() => {
      lastFocus.current = sent;
      void api
        .post("/imports/jobs/focus", { paths, regionId: batchRegionRef.current })
        .catch(ignore("Couldn't tell the imports what's on screen"));
    }, 250);
  }
  useEffect(
    () => () => {
      clearTimeout(focusTimer.current);
      if (lastFocus.current) void api.post("/imports/jobs/focus", { paths: [] }).catch(() => {});
    },
    [],
  );

  // Desktop: Choose files in the shell's own dialog, which vouches for the paths to the local API,
  // so each file can be moved once imported. Read back like a folder's files.
  async function importPicked(picked: PickedFile[]) {
    if (pickFirst) {
      const named = picked.map((p) => ({ ...p, name: p.path.split(/[\\/]/).pop()! }));
      const ok = (p: { name: string }) => importable(new File([], p.name));
      setUnsupported(named.filter((p) => !ok(p)).map((p) => p.name));
      addToPick.current(
        named
          .filter(ok)
          .map((p) => ({ name: p.name, path: p.path, file: null, mtimeMs: p.mtimeMs, fingerprint: null })),
      );
      return;
    }
    // Known by path like a folder's files; the check's own duplicate test catches ones you have.
    const named = picked.map((p) => ({ ...p, name: p.path.split(/[\\/]/).pop()! }));
    const files = named.map((p) => (importable(new File([], p.name)) ? pathFile(p) : new File([], p.name)));
    setUnsupported(files.filter((f) => !importable(f)).map((f) => f.name));
    addRowsLatest.current(files.filter(importable));
  }

  function importKnownAnyway(chosen: KnownFile[]) {
    const set = new Set(chosen);
    setKnown((prev) => prev.filter((k) => !set.has(k)));
    setFreshCount((n) => n + chosen.length);
    addRowsLatest.current(chosen.map((k) => k.file ?? pathFile({ path: k.path!, name: k.name, mtimeMs: Date.now() })));
  }

  // Choices are final once the user imports: what they left out stays out next time.
  function rememberLeftOut() {
    const left: Array<{ file: File; reason: SkipReason }> = [
      ...removedFilesRef.current.map((file) => ({ file, reason: "removed" as const })),
      ...rowsRef.current.flatMap((r) =>
        r.notWildlife && !r.possibleDuplicate
          ? [{ file: r.file, reason: r.notWildlife.marked ? ("no_animal" as const) : ("not_wildlife" as const) }]
          : [],
      ),
    ];
    removedFilesRef.current = [];
    const files = left.flatMap(({ file, reason }) => {
      const fingerprint = fingerprintsRef.current.get(file);
      return fingerprint ? [{ fingerprint, name: file.name, size: file.size, reason }] : [];
    });
    rememberSkipped(files).catch(ignore("Couldn't remember the photos left out"));
  }

  // A RAW clip and the one clip whose start and length match it (a proxy named otherwise, or from
  // another card) become one row once both are checked: the proxy's upload, suggestions and frames
  // serve the RAW clip, and only the RAW file is imported.
  useEffect(() => {
    const pairs = timedProxyPairs(rows);
    if (pairs.length === 0) return;
    for (const [rawKey, clipKey] of pairs) {
      const upload = uploadsRef.current.get(clipKey);
      uploadsRef.current.delete(clipKey);
      if (upload) uploadsRef.current.set(proxyKey(rawKey), upload);
    }
    const proxyFor = new Map(pairs);
    const clips = new Set(pairs.map(([, clipKey]) => clipKey));
    setRows((prev) => {
      const byKey = new Map(prev.map((r) => [r.key, r]));
      return prev.flatMap((r) => {
        if (clips.has(r.key)) return [];
        const clip = byKey.get(proxyFor.get(r.key) ?? "");
        if (!clip) return [r];
        return [
          {
            ...r,
            proxy: clip.file,
            suggestions: clip.suggestions,
            suggestError: clip.suggestError,
            speciesId: r.speciesId ?? clip.speciesId,
            speciesLabel: r.speciesLabel ?? clip.speciesLabel,
          },
        ];
      });
    });
  }, [rows]);

  // `jobKeys`: rows of an import job's files, under its keys; the job checks their photos.
  function addRows(added: File[], jobKeys?: Map<File, string>) {
    if (added.length === 0) return;
    const { files, proxyOf } = withProxies(added);
    const newRows: ImportRow[] = files.map((file) => {
      const path = pathsRef.current.get(file);
      const video = isVideoFile(file);
      return {
        key: jobKeys?.get(file) ?? `${file.name}-${sizeOf(file)}-${file.lastModified}-${Math.random()}`,
        file,
        // A folder's file is shown from the local API: its whole bytes only for a video played,
        // otherwise a large preview made there.
        previewUrl: path ? folderFileUrl(path, "file") : URL.createObjectURL(file),
        speciesId: presetSpecies?.id ?? null,
        speciesLabel: presetSpecies ? speciesName(presetSpecies) : null,
        general: generalOnly ? { looksLike: null } : null,
        status: "ready",
        suggestions: [],
        isRaw: isRawFile(file.name),
        previewFromServer: (!!path && !video) || isRawFile(file.name) || (!video && !isBrowserDisplayable(file)),
        rawPreviewUrl: path && !video ? folderFileUrl(path, "large") : undefined,
        isVideo: video,
        proxy: proxyOf.get(file),
        isInspecting: true,
        inspectedRegion: suggestEnabled ? regionId : null,
      };
    });
    setRows((prev) => [...prev, ...newRows]);
    // The list's small pictures, made off the page's thread as rows arrive.
    for (const r of newRows)
      if (!pathsRef.current.has(r.file) && !r.previewFromServer && !r.isVideo)
        void fileThumb(r.file).then((u) => queueThumb(r.key, u));
    const mine = newRows.filter((r) => r.isVideo || !isJobRow(r.key));
    void refreshSpace(files).then((next) => {
      if (next.tier !== "critical") return inspectRows(mine);
      uncheckedRef.current.push(...mine);
      const keys = new Set(mine.map((r) => r.key));
      setRows((prev) => prev.map((r) => (keys.has(r.key) ? { ...r, isInspecting: false } : r)));
    });
  }

  function inspectRows(list: ImportRow[]) {
    const keys = new Set(list.map((r) => r.key));
    for (const r of list) queuedRows.current.set(r.key, r);
    setRows((prev) => prev.map((r) => (keys.has(r.key) && !r.isInspecting ? { ...r, isInspecting: true } : r)));
    matchQueue.add([...keys]);
  }

  // Checks run through one queue, in the order the rows are shown (lib/matchQueue.ts). A row's
  // region comes from the batch when its match starts, unless a re-check named one (rematchRegion).
  // The queue keeps the rows it was given: a check can start before they're on screen.
  const queuedRows = useRef(new Map<string, ImportRow>());
  const exactCopies = useRef(new Set<string>());
  const rowOrderRef = useRef(new Map<string, number>());
  const rematchRegion = useRef(new Map<string, string>());
  const batchRegionRef = useLatest(suggestEnabled ? regionId : null);
  const queueJobs = useLatest({
    quick: async (key: string): Promise<void> => {
      const row = queuedRows.current.get(key);
      if (!row || row.isVideo || importingKeysRef.current.has(key)) return;
      await inspectFile(key, row.file, batchRegionRef.current, true, "quick");
    },
    match: async (key: string): Promise<Pace | null> => {
      const row = queuedRows.current.get(key);
      if (!row || importingKeysRef.current.has(key)) return null;
      const named = rematchRegion.current.get(key);
      rematchRegion.current.delete(key);
      const region = named ?? batchRegionRef.current;
      if (row.isVideo) {
        await (named
          ? inspectVideoFile(key, row.file, region)
          : inspectVideoFile(key, row.proxy ?? row.file, region, row.proxy ? proxyKey(key) : key));
        return null;
      }
      // An exact copy of a photo you have needs no matching: the quick check found its answer. So does
      // a General photo, which has no species to match.
      if (exactCopies.current.has(key) || generalOnly) {
        setRows((prev) => prev.map((r) => (r.key === key ? { ...r, isInspecting: false } : r)));
        return null;
      }
      return inspectFile(key, row.file, region, !named);
    },
  });
  const [matchQueue] = useState<MatchQueue<string>>(() =>
    createMatchQueue({
      order: (key) => rowOrderRef.current.get(key) ?? Number.MAX_SAFE_INTEGER,
      quick: (key) => queueJobs.current.quick(key),
      match: (key) => queueJobs.current.match(key),
      ahead: MATCH_AHEAD,
    }),
  );
  // Leaving the page ends its checks: nothing waiting starts afterwards.
  useEffect(() => () => matchQueue.stop(), [matchQueue]);
  const [matchPaused, setMatchPaused] = useState(false);
  function pauseMatching(on: boolean) {
    setMatchPaused(on);
    if (on) matchQueue.pause();
    else matchQueue.resume();
  }

  // Continue after freeing space: checks again, then checks the rows left unchecked and carries on
  // with a paused import.
  const pauseBaseRef = useRef<{ imported: number } | null>(null);
  async function continueAfterSpace() {
    const next = await refreshSpace();
    if (next.tier === "critical") return;
    const present = new Set(rowsRef.current.map((r) => r.key));
    const unchecked = uncheckedRef.current.filter((r) => present.has(r.key));
    uncheckedRef.current = [];
    if (unchecked.length > 0) inspectRows(unchecked);
    if (paused) {
      setPaused(null);
      void importAll();
    }
  }

  // A row as a check found it: this page's (inspectFileNow) or an import job's.
  function checkedRow(
    r: ImportRow,
    res: CheckResult,
    quick: boolean,
    inspectedRegion: string | null,
    rawPreviewUrl: string | null | undefined,
  ): ImportRow {
    const known = res.rawMatch ?? res.editedVersionOf;
    // With General on, a photo Lifer is sure isn't wildlife (not one the user marked) goes in as General,
    // and so does a copy, RAW or edit of a photo that has no species. Unsure ones stay for the species review.
    const sureGeneral = generalOn && !!res.notWildlife && !res.notWildlife.marked;
    const notWildlife = sureGeneral || generalOnly ? null : (res.notWildlife ?? null);
    const general = generalOnly
      ? { looksLike: null }
      : sureGeneral
        ? { looksLike: res.notWildlife!.looksLike }
        : generalOn && !(res.possibleDuplicate ?? known)?.speciesId && (res.possibleDuplicate ?? known)
          ? { looksLike: null }
          : null;
    return {
      ...r,
      general,
      possibleDuplicate: res.possibleDuplicate,
      suggestions: res.suggestions,
      waitingForSpecies: res.waitingForSpecies ?? false,
      rawPreviewUrl,
      notWildlife,
      maybeNotWildlife: generalOnly ? null : (res.maybeNotWildlife ?? null),
      invertebrate: generalOnly ? null : (res.invertebrate ?? null),
      rawMatch: res.rawMatch ?? null,
      editedVersionOf: res.editedVersionOf ?? null,
      // A RAW or an edited copy of a photo you already have takes that photo's species
      // (unless one was picked; the species page's own is a default, not a pick). A photo of a mode
      // without species leaves the pick to the user.
      ...(known?.speciesId && (!r.speciesId || r.speciesId === presetSpecies?.id)
        ? { speciesId: known.speciesId, speciesLabel: photoName(known) }
        : {}),
      cull: res.cull ?? null,
      subject: res.subject ?? null,
      subjectBoxes: res.subjectBoxes ?? [],
      autoSuggestions: undefined,
      gps: res.gps ?? null,
      cameraTime: res.cameraTime ?? null,
      takenAt: res.takenAt ?? null,
      versionEvidence: res.versionEvidence ?? null,
      ...(quick ? { isInspecting: true } : { inspectedRegion, isInspecting: false }),
    };
  }

  // One /uploads/inspect call does the duplicate check and, given a region, suggestions, so the
  // file is embedded once. Best-effort: a failure never blocks assigning a species by hand.
  // `cameraRegion`: rank with the region of the photo's own GPS point when it has one, so a first
  // check needs no second for its camera's region.
  // Checks still running, so Import can wait for what they find (an edited copy of a photo you
  // have, a RAW for one) rather than importing the file as a photo of its own.
  const inspectingRef = useRef(new Map<string, Promise<unknown>>());
  // "quick": only what needs no models (preview, EXIF, an identical file), so every row is in place
  // and sorted long before matching reaches it. The row keeps "Matching" until the full check.
  function inspectFile(
    key: string,
    file: File,
    forRegionId: string | null,
    cameraRegion = false,
    stage?: "quick",
  ): Promise<Pace | null> {
    const run = inspectFileNow(key, file, forRegionId, cameraRegion, stage);
    inspectingRef.current.set(key, run);
    void run.finally(() => {
      if (inspectingRef.current.get(key) === run) inspectingRef.current.delete(key);
    });
    return run;
  }
  async function inspectFileNow(
    key: string,
    file: File,
    forRegionId: string | null,
    cameraRegion: boolean,
    stage: "quick" | undefined,
  ): Promise<Pace | null> {
    const isLatest = startInspect(key);
    const quick = stage === "quick";
    try {
      // TIFF, HEIC, AVIF, JPEG 2000 and JPEG XL are matched on the server's decoded copy, which only it
      // makes. A RAW is matched on the preview inside it, which this computer can read too.
      const raw = isRawFile(file.name);
      const sourcePath = pathsRef.current.get(file);
      const local = !quick && !sourcePath && (raw || isBrowserDisplayable(file)) && shouldMatchLocally();
      const vectorsPromise = local ? computeClientVectors(file, raw) : Promise.resolve(null);
      const inspect = async (uploadId: string | null) => {
        const form = new FormData();
        // A folder's file has its quick check where it is: copied only once matching reaches it.
        if (uploadId) form.append("uploadId", uploadId);
        else form.append("sourcePath", sourcePath!);
        if (quick) form.append("stage", "quick");
        if (forRegionId) form.append("regionId", forRegionId);
        if (forRegionId && cameraRegion) form.append("cameraRegion", "1");
        const clientVectors = await vectorsPromise;
        if (clientVectors) form.append("clientVectors", clientVectors);
        return api.post("/uploads/inspect", form);
      };
      let res;
      try {
        res = await inspect(
          quick && sourcePath && !uploadsRef.current.has(key) ? null : await ensureUploaded(key, file),
        );
      } catch (err) {
        // 410: the server dropped the upload (expired), so send the file again once.
        if (!(err instanceof ApiError && err.status === 410)) throw err;
        uploadsRef.current.delete(key);
        res = await inspect(await ensureUploaded(key, file));
      }
      // Other frames of the same burst get the ranking pooled from all of them, keeping a species
      // their own keywords named on top.
      if (res.matchingMs != null) recordServerMatching(res.matchingMs);
      if (quick && res.possibleDuplicate?.exact) exactCopies.current.add(key);
      if (!isLatest()) return res.pace ?? null;
      const burst = res.burst;
      const mates = new Set(burst?.uploadIds ?? []);
      const pooledFor = (own: SuggestedSpecies[]): SuggestedSpecies[] => {
        const keyword = own[0]?.source === "keyword_tag" ? own[0] : null;
        return keyword ? [keyword, ...burst!.suggestions.filter((s) => s.id !== keyword.id)] : burst!.suggestions;
      };
      const bigPreview = !sourcePath && res.previewDataUrl ? keepPreview(key, res.previewDataUrl) : null;
      const inspectedRegion = (forRegionId && cameraRegion && res.gps?.regionId) || forRegionId;
      setRows((prev) =>
        prev.map((r) =>
          r.key !== key && r.uploadId && mates.has(r.uploadId) && !r.isInspecting && !r.chosenBox
            ? { ...r, suggestions: pooledFor(r.suggestions) }
            : r.key === key
              ? // A folder's file already has its large preview from the local API.
                checkedRow(r, res, quick, inspectedRegion, sourcePath ? r.rawPreviewUrl : bigPreview)
              : r,
        ),
      );
      // A chosen animal stays chosen: ranked again for the new region.
      const before = rowsRef.current.find((r) => r.key === key);
      if (!quick && before?.chosenBox) {
        void identifyAnimal({ ...before, inspectedRegion }, before.chosenBox).catch(() => {});
      }
      return res.pace ?? null;
    } catch {
      // A failed quick check leaves the row to its full one.
      if (isLatest() && !quick) setRows((prev) => prev.map((r) => (r.key === key ? { ...r, isInspecting: false } : r)));
      return null;
    }
  }

  // Compare's Choose the animal: species ranked on the chosen box, and on the same spot in the
  // burst's other frames, keeping the automatic answer for Reset. Nothing is saved.
  async function identifyAnimal(row: ImportRow, box: PercentBox | null) {
    if (!box) {
      const keys = new Set(row.chosenWith ?? [row.key]);
      setRows((prev) =>
        prev.map((r) =>
          keys.has(r.key) && r.chosenBox
            ? {
                ...r,
                suggestions: r.autoSuggestions ?? r.suggestions,
                autoSuggestions: undefined,
                chosenBox: null,
                chosenWith: undefined,
              }
            : r,
        ),
      );
      return;
    }
    if (!row.uploadId || !row.inspectedRegion) throw new Error(t("import.compare.animal.unavailable"));
    const res = await api.post("/uploads/identify-animal", {
      uploadId: row.uploadId,
      regionId: row.inspectedRegion,
      box,
    });
    const mates = new Set(res.burst?.uploadIds ?? []);
    const together = rowsRef.current
      .filter((r) => r.key === row.key || (r.uploadId && mates.has(r.uploadId)))
      .map((r) => r.key);
    const keys = new Set(together);
    setRows((prev) =>
      prev.map((r) =>
        keys.has(r.key)
          ? {
              ...r,
              autoSuggestions: r.autoSuggestions ?? r.suggestions,
              suggestions: res.suggestions,
              chosenBox: box,
              chosenWith: together,
            }
          : r,
      ),
    );
  }

  // Video version: suggestions from frames sampled across the clip, no duplicate check. Sent
  // once as a resumable upload that the import then reuses; a 410 resends it once.
  async function inspectVideoFile(key: string, file: File, forRegionId: string | null, uploadKey = key) {
    const isLatest = startInspect(key);
    try {
      const upload = (fresh: boolean) => {
        if (fresh) uploadsRef.current.delete(uploadKey);
        return ensureUploaded(uploadKey, file);
      };
      const res = await suggestSpeciesFromVideo(upload, forRegionId);
      if (!isLatest()) return;
      setRows((prev) =>
        prev.map((r) =>
          r.key === key
            ? {
                ...r,
                suggestions: res.suggestions,
                suggestError: res.error,
                stagedId: res.stagedId ?? null,
                clip: res.clip ?? null,
                inspectedRegion: forRegionId,
                isInspecting: false,
              }
            : r,
        ),
      );
    } catch (err) {
      console.error(err);
      if (!isLatest()) return;
      setRows((prev) =>
        prev.map((r) =>
          r.key === key
            ? { ...r, suggestError: errorMessage(err, t("import.review.suggestError")), isInspecting: false }
            : r,
        ),
      );
    }
  }

  // One toast for the lot, with Undo: what's removed is remembered as skipped at the next import.
  function removeRows(keys: string[]) {
    const gone = keys.flatMap((k) => rows.find((r) => r.key === k) ?? []);
    keys.forEach(removeRow);
    const files = gone.filter((r) => !r.captureId).map((r) => r.file);
    if (files.length === 0) return;
    const remembered = gone.some((r) => !r.captureId && !r.possibleDuplicate && fingerprintsRef.current.has(r.file));
    toast.show(
      t(remembered ? "import.rows.removedRemembered" : "import.rows.removed", {
        count: files.length,
        formatted: formatNumber(files.length),
      }),
      {
        actions: [
          {
            label: t("common.undo"),
            onClick: () => {
              removedFilesRef.current = removedFilesRef.current.filter((f) => !files.includes(f));
              addRows(files);
            },
          },
        ],
      },
    );
  }

  function removeRow(key: string) {
    const removed = rows.find((r) => r.key === key);
    // Its partner keeps the species and verdict it showed.
    const partner = rows.find((r) => r.key === removed?.partnerKey);
    setRows((prev) => {
      const row = prev.find((r) => r.key === key);
      if (row) releasePictures(row);
      return prev
        .filter((r) => r.key !== key)
        .map((r) =>
          r.key === partner?.key
            ? {
                ...r,
                speciesId: partner.speciesId,
                speciesLabel: partner.speciesLabel,
                notWildlife: partner.notWildlife,
              }
            : r,
        );
    });
    matchQueue.remove([key]);
    queuedRows.current.delete(key);
    if (removed && !removed.captureId) dropUpload(key, removed.uploadId);
    if (removed && !removed.captureId && !removed.possibleDuplicate) removedFilesRef.current.push(removed.file);
    review.forgetRow(key);
    forgetJobFile(key);
  }

  // Failed ones count: Import tries them again.
  const readyRows = rows.filter(
    (r) => (r.speciesId || r.general) && (r.status === "ready" || r.status === "error") && !skipsRow(r) && !skipKind(r),
  );
  const readyCount = photoCount(readyRows);

  // Photos this import leaves out (not wildlife, marked "No animal", already in the library) wait in
  // one section at the end, out of the groups, their counts and the keys.
  const skippedRows = useMemo(() => rows.filter((r) => skipKind(r)), [rows]);
  // Outings, oldest first; the review keys walk the rows in the order they're shown.
  const groups = useMemo(() => groupImportRows(rows.filter((r) => !skipKind(r))), [rows]);
  const orderedRows = useMemo(() => groups.flat(), [groups]);

  // A batch going into no trip: each group's photos are checked against the trips they could be
  // part of, and the page asks (ImportTripNote). Nothing joins a trip unless the user says so. A
  // RAW or edited copy of a photo already in Lifer joins that photo, and its trip, so isn't asked about.
  const asksAboutTrip = (r: ImportRow) => !r.captureId && !r.editedVersionOf && !r.rawMatch;
  const [tripOffers, setTripOffers] = useState<Record<string, OfferedTrip[]>>({});
  const [offeredTrips, setOfferedTrips] = useState<Record<string, OfferedTrip>>({});
  const [tripDismissed, setTripDismissed] = useState<Set<string>>(new Set());
  const tripQuery = useMemo(
    () =>
      tripId
        ? []
        : groups.flatMap((g) => {
            const rows = g.filter((r) => r.takenAt && asksAboutTrip(r));
            if (rows.length === 0) return [];
            return [
              {
                key: g[0].key,
                times: rows.map((r) => r.takenAt!),
                points: rows.flatMap((r) => (r.gps ? [{ lat: r.gps.lat, lon: r.gps.lon }] : [])),
                regionIds: [...new Set(rows.flatMap((r) => (r.gps?.regionId ? [r.gps.regionId] : [])))],
              },
            ];
          }),
    [groups, tripId],
  );
  const tripQueryKey = JSON.stringify(tripQuery);
  useEffect(() => {
    if (tripQuery.length === 0) return;
    // Waits for a pick's checks to settle a little, so a big folder asks a few times, not hundreds.
    const timer = setTimeout(() => {
      api
        .post("/trips/import-suggestions", { groups: tripQuery })
        .then(({ groups: found }) => {
          setTripOffers(Object.fromEntries(found.map((g) => [g.key, g.trips])));
          setOfferedTrips((prev) => ({
            ...prev,
            ...Object.fromEntries(found.flatMap((g) => g.trips.map((trip) => [trip.id, trip]))),
          }));
        })
        .catch(ignore("Couldn't look for trips these photos belong to"));
    }, 600);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the serialised query is the dependency
  }, [tripQueryKey]);
  const previewRows = useMemo(() => [...orderedRows, ...skippedRows], [orderedRows, skippedRows]);
  const previewIndex = previewKey ? previewRows.findIndex((r) => r.key === previewKey) : -1;
  // The previewed photo left the import (removed): the preview closes rather than show another.
  useEffect(() => {
    if (previewKey && previewIndex < 0) setPreviewKey(null);
  }, [previewKey, previewIndex]);

  // A staged saved place carries no region, so the spots' own regions are looked up once chosen.
  const [spotRegions, setSpotRegions] = useState<Record<string, string | null>>({});
  const stagedSpots = [...new Set(rows.flatMap((r) => (r.place?.spotId ? [r.place.spotId] : [])))].sort().join(",");
  useEffect(() => {
    if (!stagedSpots || stagedSpots.split(",").every((id) => id in spotRegions)) return;
    api
      .get("/saved-spots")
      .then(({ spots }) => setSpotRegions(Object.fromEntries(spots.map((s) => [s.id, s.regionId]))))
      .catch(ignore("Couldn't load the saved places' regions"));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetch only for a spot not looked up yet
  }, [stagedSpots]);

  // Each row's region for suggestions: its place's, its camera's, its group's, else the batch's.
  const rowRegions = useMemo(() => {
    const placeRegion = (p: StagedPlace | null | undefined) =>
      p?.regionId ?? (p?.spotId ? spotRegions[p.spotId] : null) ?? null;
    const out = new Map<string, string | null>();
    for (const g of groups) {
      const groupRegion = placeRegion(groupPlace(g)) ?? g.find((r) => r.gps?.regionId)?.gps?.regionId ?? null;
      for (const r of g) out.set(r.key, placeRegion(r.place) ?? r.gps?.regionId ?? groupRegion ?? regionId);
    }
    return out;
  }, [groups, spotRegions, regionId]);

  // Re-checks only the rows whose region changed (a place chosen, the batch region switched, a
  // neighbour's GPS read), marking them first so each change asks once.
  useEffect(() => {
    if (!suggestEnabled) return;
    const stale = new Map<string, string>();
    for (const r of rows) {
      const want = rowRegions.get(r.key);
      if (want && want !== r.inspectedRegion && !r.isInspecting && !r.captureId && r.status !== "uploading")
        stale.set(r.key, want);
    }
    if (stale.size === 0) return;
    setRows((prev) =>
      prev.map((r) => (stale.has(r.key) ? { ...r, inspectedRegion: stale.get(r.key), isInspecting: true } : r)),
    );
    for (const [key, region] of stale) rematchRegion.current.set(key, region);
    for (const r of rows) if (stale.has(r.key)) queuedRows.current.set(r.key, r);
    matchQueue.rematch([...stale.keys()]);
  }, [rows, rowRegions, suggestEnabled, matchQueue]);

  const stage = (keys: string[], change: Partial<ImportRow>) => {
    const set = new Set(keys);
    setRows((prev) => prev.map((r) => (set.has(r.key) ? { ...r, ...change } : r)));
  };

  const review = useImportReview(orderedRows, setRows, {
    onAllAssignedEnter: () => void importAll(),
    enterStartsImport: !importing && readyCount > 0,
  });
  // Sports: photos with no event are offered new events, one card each (ImportEventCard).
  const sportsView = useViewMode().view === "sports";
  const importEvents = useImportEvents({
    photos: useMemo(
      () =>
        sportsView && !tripId
          ? orderedRows.flatMap((r) =>
              r.takenAt && asksAboutTrip(r) && !r.tripId ? [{ key: r.key, takenAt: r.takenAt, gps: r.gps }] : [],
            )
          : [],
      [orderedRows, sportsView, tripId],
    ),
    enabled: sportsView && !tripId,
    stage: (keys, change) => stage(keys, change),
  });
  const {
    selected,
    bulkKeys,
    toggleSelected,
    focusedRowKey,
    setFocusedRowKey,
    activeRow,
    highlightIndex,
    assignSpecies,
    assignAndAdvance,
  } = review;

  // The queue goes down the list as shown, rows on screen and the photo opened first.
  useEffect(() => {
    rowOrderRef.current = new Map(previewRows.map((r, i) => [r.key, i]));
  }, [previewRows]);
  const visibleRef = useRef(new Set<string>());
  const lookedAt = [previewKey, review.compare?.key, focusedRowKey].filter((k): k is string => !!k);
  const lookedAtKey = lookedAt.join("\n");
  const showLookedAt = useLatest(() => {
    const order = rowOrderRef.current;
    const onScreen = [...visibleRef.current].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    matchQueue.show([...lookedAt, ...onScreen]);
    focusJobs([...lookedAt, ...onScreen]);
  });
  const focusRegion = suggestEnabled ? regionId : null;
  useEffect(() => showLookedAt.current(), [lookedAtKey, showLookedAt, focusRegion]);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const key = (e.target as HTMLElement).dataset.importRow;
        if (!key) continue;
        if (e.isIntersecting) visibleRef.current.add(key);
        else visibleRef.current.delete(key);
      }
      showLookedAt.current();
    });
    document.querySelectorAll("[data-import-row]").forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [previewRows.length, showLookedAt]);

  // A row found late to leave out (a duplicate, not wildlife) above the outlined photo leaves the list: whatever scrolls the page moves
  // by as much, so the outlined photo stays where it was on screen.
  const anchor = useRef<{ key: string; top: number; skipped: number } | null>(null);
  const activeKey = activeRow?.key ?? null;
  useLayoutEffect(() => {
    const el = activeKey ? document.querySelector(`[data-import-row="${CSS.escape(activeKey)}"]`) : null;
    const prev = anchor.current;
    if (el && prev && prev.key === activeKey && prev.skipped !== skippedRows.length) {
      const moved = el.getBoundingClientRect().top - prev.top;
      if (moved) scrollParentOf(el).scrollBy(0, moved);
    }
    anchor.current =
      el && activeKey ? { key: activeKey, top: el.getBoundingClientRect().top, skipped: skippedRows.length } : null;
    // Only when either changes: measuring forces a layout of the whole list, which after every
    // render made each confirm in a long import take a fraction of a second. Scrolling keeps the
    // anchor current between them (below).
  }, [activeKey, skippedRows.length]);
  useEffect(() => {
    // Scrolling by hand moves the anchor with it. Measured once a frame, when the page lays out
    // anyway: per scroll event, a smooth scroll forced a full layout of a long list dozens of times.
    let frame = 0;
    const measure = () => {
      frame = 0;
      const a = anchor.current;
      const el = a && document.querySelector(`[data-import-row="${CSS.escape(a.key)}"]`);
      if (a && el) a.top = el.getBoundingClientRect().top;
    };
    const onScroll = () => {
      frame ||= requestAnimationFrame(measure);
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, []);

  // "Import anyway" puts each back in the list (a duplicate filed under its earlier species).
  const importSkippedAnyway = (keys: string[]) =>
    keys.forEach((k) => {
      const row = rows.find((r) => r.key === k);
      if (row) review.dismissWarning(k, skipKind(row) === "duplicate" ? "possibleDuplicate" : "notWildlife");
    });

  async function importAll() {
    if (importing) return;
    const importable = (r: ImportRow) =>
      !!(r.speciesId || r.general) && (r.status === "ready" || r.status === "error") && !skipsRow(r) && !skipKind(r);
    // Import pressed while files are still being checked waits for those checks (the button shows
    // it's busy), so each file goes in as what they found.
    setImporting(true);
    const checking = rows.filter(importable).flatMap((r) => inspectingRef.current.get(r.key) ?? []);
    if (checking.length > 0) {
      await Promise.race([Promise.allSettled(checking), new Promise((r) => setTimeout(r, INSPECT_WAIT_MS))]);
      // Their answers are in state; one tick lets the screen take them before they're read.
      await new Promise((r) => setTimeout(r, 0));
    }
    const toImport = rowsRef.current.filter(importable);
    if (toImport.length === 0) {
      setImporting(false);
      toast.info(t("import.rows.nothingLeftToImport"));
      return;
    }
    // Too full to start: the notice says how much to free.
    const before = await refreshSpace();
    if (before.tier === "critical") {
      setImporting(false);
      return;
    }
    // Every photo would fail with the library folder's drive unplugged: say so and don't start.
    // Ones filed in a trip's folder or a chosen drive don't need it; any that do fail on their own.
    const toLibrary = !volumeId && toImport.every((r) => !(r.tripId ?? tripId));
    const folder = toLibrary
      ? await api
          .get<{
            problems: Array<{ folder: string; path: string; problem?: string }>;
            importsHeldLocally?: boolean;
          }>("/library/folder-status")
          .catch(() => null)
      : null;
    // A known library drive that's only unplugged: photos wait on this computer and move in later.
    // One that only answered slowly is unknown, so the imports themselves find out.
    const gone = folder?.importsHeldLocally
      ? undefined
      : folder?.problems.find((p) => p.folder === "library" && p.problem !== "unreachable");
    if (gone) {
      setImporting(false);
      toast.error(t("import.rows.libraryFolderMissing", { folder: gone.path }));
      window.dispatchEvent(new Event(LIBRARY_FOLDER_UNAVAILABLE));
      return;
    }
    rememberLeftOut();
    for (const row of toImport) importingKeysRef.current.add(row.key);
    // Going in as they are: a match still waiting would only be thrown away.
    matchQueue.remove(toImport.map((r) => r.key));
    setRows((prev) =>
      prev.map((r) =>
        toImport.some((t) => t.key === r.key)
          ? { ...r, status: "uploading", uploadError: undefined, isInspecting: false }
          : r,
      ),
    );
    for (const r of toImport) if (isJobRow(r.key)) importingJobRows.add(r.key);
    // Rows already imported earlier count as covered; anything still unassigned would be lost.
    onImportStarted?.(
      rowsRef.current.every(
        (r) => r.status === "done" || r.notWildlife || skipsRow(r) || toImport.some((t) => t.key === r.key),
      ),
      regionId,
    );

    // A RAW goes in one request with its paired edit, so the two become one photo with both files.
    const byKey = new Map(toImport.map((r) => [r.key, r]));
    const rawWith = new Map<string, ImportRow>();
    for (const r of toImport) {
      const p = r.partnerKey ? byKey.get(r.partnerKey) : undefined;
      if (p && r.isRaw && !p.isRaw && p.speciesId === r.speciesId) rawWith.set(p.key, r);
    }
    const riding = new Set([...rawWith.values()].map((r) => r.key));
    const requests = toImport.filter((r) => !riding.has(r.key));

    const committed: CommittedImport[] = [];
    let movedCount = 0;
    // Originals left where they were (STAYED_WHY): not videos, failures or ones held back.
    let stayedCount = 0;
    let sidecarCount = 0;
    // Rows sent without a path to move (not_picked), and the last reason one stayed, which the
    // summary gives in full when only one did.
    const unmovable = new Set<string>();
    let lastMoveNote = "";
    // Set when the drive fills: rows not started stay ready for Continue.
    let stop = false;
    let sinceCheck = 0;
    const holdBack = (keys: string[], jobId: string) => {
      setRows((prev) =>
        prev.map((r) =>
          keys.includes(r.key) ? { ...r, status: "ready", uploadProgress: null, uploadError: undefined } : r,
        ),
      );
      settleExternalJob(jobId, undefined, true);
    };
    // Every file joins the global upload banner now, so its count is the whole import from the
    // start (not just the ones begun); the uploads keep going if this screen unmounts.
    for (const row of requests)
      rowJobsRef.current.set(row.key, registerExternalJob(row.speciesId ?? "", row.file.name));
    await mapWithConcurrency(requests, before.tier === "ok" ? UPLOAD_CONCURRENCY : 1, async (row) => {
      const jobId = rowJobsRef.current.get(row.key)!;
      const onProgress = (sent: number, total: number) => setRowProgress(row.key, sent, total);
      const raw = rawWith.get(row.key);
      const keys = raw ? [row.key, raw.key] : [row.key];
      let imported = false;
      try {
        if (stop) return holdBack(keys, jobId);
        const outcome = await commitImport(
          {
            speciesId: row.speciesId,
            isVideo: !!row.isVideo,
            cullOption,
            tripId: row.tripId ?? tripId,
            albumId,
            volumeId,
            // Its own GPS, place or group region wins over the batch's.
            regionId: rowRegions.get(row.key) ?? regionId,
            // A label staged while the import runs still goes in.
            locationLabel: rowsRef.current.find((r) => r.key === row.key)?.label ?? "",
          },
          {
            ensureUploaded: () => ensureUploaded(row.key, row.file),
            // A 410 on the reused upload sends the file again.
            post: async (endpoint, uploadId, addFields) => {
              const rawUploadId = raw ? await ensureUploaded(raw.key, raw.file) : null;
              const proxyUploadId = row.proxy ? await ensureUploaded(proxyKey(row.key), row.proxy) : null;
              // Only a file read from its folder on this computer can be moved; a RAW and its
              // JPG go together or not at all.
              const from = moving && !row.isVideo ? pathsRef.current.get(row.file) : undefined;
              const rawFrom = raw ? pathsRef.current.get(raw.file) : undefined;
              const moveBoth = from && (!raw || rawFrom);
              if (moving && !row.isVideo && !moveBoth) unmovable.add(row.key);
              return postUploadedFile(endpoint, row.file, {
                stagedId: row.isVideo ? row.stagedId : undefined,
                uploadId,
                onProgress,
                addFields: (form) => {
                  addFields(form);
                  if (rawUploadId) form.append("rawUploadId", rawUploadId);
                  if (proxyUploadId) form.append("proxyUploadId", proxyUploadId);
                  if (moveBoth) form.append("moveSourcePath", from);
                  if (moveBoth && rawFrom) form.append("moveRawSourcePath", rawFrom);
                },
              });
            },
          },
        );
        for (const k of keys) uploadsRef.current.delete(k);
        uploadsRef.current.delete(proxyKey(row.key));
        if (outcome.kind === "rejected") {
          // The server read a reject this screen hadn't seen yet (the check failed or was still
          // running), and the import skips those.
          setRows((prev) =>
            prev.map((r) =>
              keys.includes(r.key)
                ? { ...r, status: "ready", uploadId: null, cull: { verdict: "reject", label: r.cull?.label ?? null } }
                : r,
            ),
          );
          settleExternalJob(jobId);
          return;
        }
        const captureId = outcome.captureId;
        const joined: CommittedImport["joined"] = outcome.joined && { ...outcome.joined };
        // A RAW joins the photo it belongs to; a species picked for it here corrects that photo.
        if (row.rawMatch && captureId === row.rawMatch.captureId && row.speciesId !== row.rawMatch.speciesId) {
          const previousSpeciesId = row.rawMatch.speciesId;
          await api
            .patch(apiPath("/captures/{id}/reassign", { id: captureId }), { speciesId: row.speciesId! })
            .then(() => {
              if (joined) joined.previousSpeciesId = previousSpeciesId;
            })
            .catch((err: unknown) => toast.error(errorMessage(err, t("import.rows.reassignFailed"))));
        }
        for (const key of keys) committed.push({ key, captureId, joined });
        // Goes to the Trash once it's in the library folder (on another drive, a moment later).
        const movesLater = outcome.sourceMove?.reason === "after_library_save";
        if (outcome.sourceMove?.moved || movesLater) movedCount++;
        else if (outcome.sourceMove) stayedCount++;
        sidecarCount += outcome.sourceMove?.sidecars ?? 0;
        const stayedWhy =
          outcome.sourceMove && !outcome.sourceMove.moved && !movesLater
            ? outcome.sourceMove.reason
            : unmovable.has(row.key)
              ? "not_picked"
              : null;
        if (stayedWhy === "not_picked") stayedCount++;
        const moveNote = stayedWhy
          ? t(STAYED_WHY[stayedWhy as keyof typeof STAYED_WHY] ?? STAYED_WHY.trash_failed)
          : undefined;
        if (moveNote) lastMoveNote = moveNote;
        setRows((prev) => prev.map((r) => (keys.includes(r.key) ? { ...r, status: "done", captureId, moveNote } : r)));
        keys.forEach(forgetJobFile);
        imported = true;
        settleExternalJob(jobId);
        if (++sinceCheck % SPACE_CHECK_EVERY === 0 && (await refreshSpace()).tier === "critical") stop = true;
      } catch (err) {
        if (isDiskFullError(err) || (err instanceof ApiError && err.code === "library_folder_unavailable")) {
          stop = true;
          return holdBack(keys, jobId);
        }
        const message = errorMessage(err, t("import.rows.uploadFailed"));
        setRows((prev) =>
          prev.map((r) => (keys.includes(r.key) ? { ...r, status: "error", error: message, uploadProgress: null } : r)),
        );
        settleExternalJob(jobId, message);
        // The RAW's upload may be what expired: a retry sends it again.
        if (raw) uploadsRef.current.delete(raw.key);
      } finally {
        rowJobsRef.current.delete(row.key);
        keys.forEach((k) => importingJobRows.delete(k));
        if (!imported) notImported.forEach((listen) => listen(keys));
        for (const k of keys) importingKeysRef.current.delete(k);
      }
    });

    setLastBatch(committed);
    setImporting(false);
    const imported = uniqueCaptures(committed).length + (pauseBaseRef.current?.imported ?? 0);
    if (stop) {
      await refreshSpace();
      pauseBaseRef.current = { imported };
      setPaused({ imported, total: imported + requests.length - uniqueCaptures(committed).length });
    } else pauseBaseRef.current = null;
    // With Move on, files the library already has go to the Trash in the same pass.
    const { cleared, sidecars: clearedSidecars } = moving ? await clearAlreadyImported() : { cleared: 0, sidecars: 0 };
    if (committed.length === 0) return;
    // The staged places, read as they are now (they can change while files upload), in one step.
    const latest = new Map(rowsRef.current.map((r) => [r.key, r]));
    // A RAW imported with its edit shares the edit's capture: one photo.
    const photos = uniqueCaptures(committed);
    const places = placeAssignments(
      photos.map((c) => {
        const r = latest.get(c.key) ?? toImport.find((x) => x.key === c.key);
        return { captureId: c.captureId, place: r?.place, label: r?.label };
      }),
    );
    const placed =
      places.length === 0
        ? null
        : await api.post("/places/apply", { places }).catch((err: unknown) => {
            toast.error(errorMessage(err, t("import.rows.placesFailed")));
            return null;
          });
    onImported?.();
    // The page may be gone by now (BulkImportPage leaves once uploads start), so the result and
    // its undo go in a toast, which shows wherever the user is.
    const species = new Set(toImport.filter((r) => committed.some((c) => c.key === r.key)).map((r) => r.speciesId));
    const onlySpecies = species.size === 1 ? [...species][0] : null;
    reportResultShownElsewhere();
    const stayed = stayedCount;
    const moveSummary = moving
      ? [
          movedCount > 0
            ? t("import.move.moved", {
                count: movedCount,
                formatted: formatNumber(movedCount),
                sidecars: sidecarCount,
              })
            : "",
          cleared > 0
            ? t("import.move.cleared", { count: cleared, formatted: formatNumber(cleared), sidecars: clearedSidecars })
            : "",
          stayed === 1
            ? lastMoveNote
            : stayed > 1
              ? t("import.move.stayed", { count: stayed, formatted: formatNumber(stayed) })
              : "",
        ]
          .filter(Boolean)
          .join(" ")
      : "";
    const filed = t("import.rows.filed", { photos: photos.length, species: species.size });
    toast.show(moveSummary ? `${filed}. ${moveSummary}` : filed, {
      tone: "success",
      actions: [
        {
          label: t("import.rows.view"),
          onClick: () => navigate(onlySpecies ? `/species/${onlySpecies}` : regionId ? `/?region=${regionId}` : "/"),
        },
        { label: t("import.rows.undo"), onClick: () => void undoBatch(committed) },
      ],
    });
    if (placed && placed.applied > 0)
      toast.show(t("import.rows.placesSet", { count: placed.applied, formatted: formatNumber(placed.applied) }), {
        tone: "success",
        actions: [{ label: t("import.rows.undo"), onClick: () => void undoPlaces() }],
      });
    // Photos taken during a trip they weren't imported into: a hint to review them there.
    api
      .post("/trips/matching", { captureIds: photos.map((c) => c.captureId) })
      .then(({ trips }) => {
        const trip = trips[0];
        if (!trip) return;
        toast.show(t("import.rows.tripHint", { count: trip.count, name: trip.name }), {
          actions: [{ label: t("trips.suggestions.review"), onClick: () => navigate(`/trips/${trip.id}`) }],
        });
      })
      .catch(() => {});
  }

  // Known files from a folder on this computer whose exact bytes the library holds, sent to the
  // Trash (the server checks each again). Returns how many went, and their sidecars.
  async function clearAlreadyImported(): Promise<{ cleared: number; sidecars: number }> {
    const paths = known.flatMap((k) => (k.status === "imported" && k.path ? [k.path] : []));
    let cleared = 0;
    let sidecars = 0;
    const gone = new Set<string>();
    for (let i = 0; i < paths.length; i += 2000) {
      const res = await api
        .post("/uploads/source-folders/clear", { paths: paths.slice(i, i + 2000) })
        .catch(() => null);
      if (!res) break;
      cleared += res.cleared;
      sidecars += res.sidecars;
      for (const p of res.trashed) gone.add(p);
    }
    if (gone.size > 0) setKnown((prev) => prev.filter((k) => !k.path || !gone.has(k.path)));
    return { cleared, sidecars };
  }

  // A photo that couldn't be undone is still on the server, so its row stays imported (and
  // undoable) rather than going back to "ready", where importing it again would duplicate it.
  // Undo can run from the page and from the toast, so skip rows the other already handled.
  const settledKeys = useRef(new Set<string>());
  async function undoBatch(all: CommittedImport[]) {
    const batch = all.filter((c) => !settledKeys.current.has(c.key));
    if (batch.length === 0) return;
    const { undone, failed, kept } = await undoImports(
      batch,
      {
        deleteCapture: (captureId) => api.delete(apiPath("/captures/{id}", { id: captureId })),
        undoLink: (originalId) => api.post("/uploads/raw/undo-link", { originalId }),
        reassign: (captureId, speciesId) =>
          speciesId
            ? api.patch(apiPath("/captures/{id}/reassign", { id: captureId }), { speciesId })
            : api.post("/captures/move-mode", {
                captureIds: [captureId],
                // Back to the mode the photo the RAW joined was in.
                mode: rows.find((r) => r.rawMatch?.captureId === captureId)?.rawMatch?.domain ?? "general",
              }),
      },
      UPLOAD_CONCURRENCY,
    );
    for (const c of [...undone, ...kept]) settledKeys.current.add(c.key);
    if (undone.length > 0) {
      reportImportsRemoved();
      photosDeleted();
    }
    setRows((prev) => resetUndoneRows(prev, undone));
    setLastBatch((prev) => prev.filter((c) => !settledKeys.current.has(c.key)));
    if (failed.length > 0) {
      toast.error(t("import.rows.undoPartlyFailed", { count: uniqueCaptures(failed).length }));
    }
    if (kept.length > 0) {
      toast.show(t("import.rows.undoKept", { count: uniqueCaptures(kept).length }));
    }
  }
  const doneCount = rows.filter((r) => r.status === "done").length;
  // "339 files, 312 ready to import, 14 not wildlife, 3 already in Lifer", leaving out the zeros.
  const kindCount = (kind: SkipKind) => skippedRows.filter((r) => skipKind(r) === kind).length;
  const similarCount = skippedRows.filter((r) => r.possibleDuplicate && !r.possibleDuplicate.exact).length;
  const matchingCount = rows.filter((r) => r.isInspecting && r.status === "ready").length;
  // This page's own matching (its Pause, and the tray's): an import job's has its own.
  const ownMatching = rows.filter((r) => r.isInspecting && r.status === "ready" && !isJobRow(r.key)).length;
  const matchTotal = rows.filter((r) => r.status === "ready" && !isJobRow(r.key)).length;
  // The Activity tray shows the same matching, with its own Pause.
  const pauseRef = useLatest(pauseMatching);
  useEffect(() => {
    reportImportMatching(
      ownMatching > 0 || matchPaused
        ? {
            matched: matchTotal - ownMatching,
            total: matchTotal,
            paused: matchPaused,
            setPaused: (on) => pauseRef.current(on),
          }
        : null,
    );
  }, [ownMatching, matchTotal, matchPaused, pauseRef]);
  useEffect(() => () => reportImportMatching(null), []);
  const summaryParts = [
    t("import.rows.filesCount", { count: rows.length, formatted: formatNumber(rows.length) }),
    ...(
      [
        ["import.rows.readyCount", readyCount],
        ["import.rows.matchingCount", matchingCount],
        ["import.rows.doneCount", doneCount],
        ["import.rows.notWildlifeCount", kindCount("notWildlife")],
        ["import.rows.markedCount", kindCount("marked")],
        ["import.rows.duplicateCount", kindCount("duplicate") - similarCount],
        ["import.rows.similarCount", similarCount],
      ] as const
    ).flatMap(([key, n]) => (n > 0 ? [t(key, { count: n, formatted: formatNumber(n) })] : [])),
  ];
  // "photo"/"video" for a single-kind batch, "file" for a mixed one.
  const readyHasVideo = readyRows.some((r) => r.isVideo);
  const readyHasPhoto = readyRows.some((r) => !r.isVideo);
  const importKey =
    readyHasVideo && readyHasPhoto
      ? "import.rows.importFiles"
      : readyHasVideo
        ? "import.rows.importVideos"
        : "import.rows.importPhotos";
  const importButton = (
    <Button size={actionsTarget ? undefined : "sm"} onClick={importAll} loading={importing} disabled={readyCount === 0}>
      {importing ? t("import.rows.importing") : t(importKey, { count: readyCount })}
    </Button>
  );
  // A row's small picture: for a folder's file the local API's (not the whole file decoded here),
  // for a format the browser can't show the check's, else the file itself.
  const rowThumb = (r: ImportRow): string | null => {
    const path = r.isVideo ? undefined : pathsRef.current.get(r.file);
    if (path) return folderFileUrl(path, "small");
    return r.thumbUrl ?? null;
  };
  // One stable object for every line, always calling this render's handlers, so a line renders
  // again only when its own row or state changes (ReviewLine).
  const speciesDraft = useRef({ key: "", text: "" });
  const lineActions = useLatest<LineActions>({
    preview: setPreviewKey,
    remove: (key) => removeRows([key]),
    toggle: toggleSelected,
    focus: setFocusedRowKey,
    draft: (key) => (speciesDraft.current.key === key ? speciesDraft.current.text : ""),
    setDraft: (key, text) => {
      speciesDraft.current = { key, text };
    },
    pick: assignAndAdvance,
    dismiss: review.dismissWarning,
    compare: review.openCompare,
    noAnimal: (key) => review.markNoAnimal([key]),
  });

  // One right-click menu for the whole list. On a ticked photo still to confirm it acts on all of
  // those; a confirmed photo's tick only means it's confirmed.
  const rowMenu = useDropdownMenu<{ key: string; point: Point }>();
  const menuRow = rowMenu.openKey && rows.find((r) => r.key === rowMenu.openKey!.key);
  const menuKeys = menuRow && bulkKeys.includes(menuRow.key) ? bulkKeys : menuRow ? [menuRow.key] : [];
  function openRowMenu(e: ReactMouseEvent) {
    const el = (e.target as Element).closest<HTMLElement>("[data-import-row]");
    const row = el && rows.find((r) => r.key === el.dataset.importRow);
    if (!row || row.status === "uploading" || row.status === "done" || keepsSystemMenu(e.target)) return;
    e.preventDefault();
    rowMenu.setOpenKey({ key: row.key, point: menuPoint(e, el) });
  }

  return (
    <div className="space-y-item" onContextMenu={openRowMenu}>
      {menuRow && (
        <Menu open onToggle={rowMenu.close} menuRef={rowMenu.ref} anchorPoint={rowMenu.openKey!.point}>
          <MenuPanel className="w-max min-w-44">
            <MenuItems
              items={[
                ...(!generalOnly && menuKeys.length === 1 && !menuRow.notWildlife && !menuRow.possibleDuplicate
                  ? [{ label: t("import.rows.menu.setSpecies"), onSelect: () => setFocusedRowKey(menuRow.key) }]
                  : []),
                ...(!generalOnly &&
                !menuRow.general &&
                !menuRow.notWildlife &&
                !menuRow.possibleDuplicate &&
                !menuRow.rawMatch &&
                !menuRow.editedVersionOf &&
                !menuRow.samePhotoAs
                  ? [{ label: t("import.rows.menu.compare"), onSelect: () => review.openCompare(menuRow.key) }]
                  : []),
                ...(!generalOnly &&
                !menuRow.general &&
                !menuRow.notWildlife &&
                !menuRow.possibleDuplicate &&
                !menuRow.speciesId &&
                !menuRow.samePhotoAs
                  ? [
                      {
                        label: t("import.rows.menu.noAnimal", { count: menuKeys.length }),
                        onSelect: () => review.markNoAnimal(menuKeys),
                      },
                    ]
                  : []),
                {
                  label: t("import.rows.menu.remove", { count: menuKeys.length }),
                  onSelect: () => removeRows(menuKeys),
                  danger: true,
                },
              ]}
            />
          </MenuPanel>
        </Menu>
      )}
      {suggestEnabled && (
        <div>
          <p className="text-callout">
            <span className="text-ink">{t("captureEdit.location.region")}</span>
            <span className="ml-1.5 text-footnote text-muted">{t("import.rows.forSuggestions")}</span>
          </p>
          <div className="mt-1">
            <RegionBrowser
              regionId={regionId}
              onChange={selectRegion}
              suggestedRegionIds={[suggestedRegionId, lastRegionId]}
            />
          </div>
          {!regionId && <p className="mt-1 text-footnote text-muted">{t("import.rows.pickRegion")}</p>}
          {matchingDownloading && (
            <p role="status" className="mt-1 text-footnote text-muted">
              {matchingPercent != null
                ? t("import.rows.matchingDownloadingPercent", { percent: matchingPercent })
                : t("import.rows.matchingDownloading")}
            </p>
          )}
          {localMatching && <p className="mt-1 text-footnote text-muted">{t("import.rows.localMatching")}</p>}
        </div>
      )}

      <FilePickArea
        prompt={t("import.rows.pickPrompt")}
        hint={t("import.rows.pickHint")}
        accept={`${PHOTO_ACCEPT},${VIDEO_ACCEPT},${[...VENDOR_RAW_EXTENSIONS].join(",")}`}
        onFiles={(files, fromFolder) => addFiles(files, fromFolder)}
        onFolders={desktop ? importFolders : undefined}
        onChooseFiles={
          desktop
            ? async () => {
                const picked = await pickImportFilesNative();
                if (picked === undefined) return false;
                if (picked) void importPicked(picked);
                return true;
              }
            : undefined
        }
        onChooseFolder={
          desktop
            ? async () => {
                const paths = await pickFoldersNative();
                if (paths === undefined) return false;
                if (paths) importFolders(paths);
                return true;
              }
            : undefined
        }
      />
      <FormMessage
        error={
          unsupported.length > 0
            ? t("import.rows.unsupported", {
                count: unsupported.length,
                names: unsupported.slice(0, UNSUPPORTED_NAMES_SHOWN).join(", "),
                more: Math.max(0, unsupported.length - UNSUPPORTED_NAMES_SHOWN),
              })
            : null
        }
        className="wrap-anywhere"
      />
      <div className="flex items-start gap-3">
        <Switch label={t("import.pick.label")} checked={pickFirst} onChange={choosePickFirst} />
        <div className="min-w-0">
          <p className="text-callout text-ink">{t("import.pick.label")}</p>
          <p className="text-footnote text-muted">{t("import.pick.help")}</p>
        </div>
      </div>
      {desktop && (
        <div className="flex items-start gap-3">
          <Switch label={t("import.move.label")} checked={moveOriginals} onChange={chooseMove} disabled={importing} />
          <div className="min-w-0">
            <p className="text-callout text-ink">{t("import.move.label")}</p>
            <p className="text-footnote text-muted">{t("import.move.help")}</p>
          </div>
        </div>
      )}
      <RunningImports jobs={jobScope === "import" ? allJobs : pageJobs} />
      {filingOffer && (
        <FilingOffer key={filingOffer.join("\n")} folders={filingOffer} onDone={() => setFilingOffer(null)} />
      )}
      <RecentImportFolders onImport={importFolders} busyPath={null} />
      <KnownFiles
        known={known}
        fresh={freshCount}
        edited={editedCount}
        checking={checking}
        onImportAnyway={(chosen) => void importKnownAnyway(chosen)}
        clear={
          desktop && known.some((k) => k.status === "imported" && k.path) ? (
            <ClearKnownFiles
              paths={known.flatMap((k) => (k.status === "imported" && k.path ? [k.path] : []))}
              onCleared={(gone) => setKnown((prev) => prev.filter((k) => !k.path || !gone.has(k.path)))}
            />
          ) : null
        }
      />
      {pickFirst && pick.items.length > 0 && (
        <ImportPickGrid
          key={pickScope}
          items={pick.items}
          initialSelected={pick.selected}
          onSelectionChange={(selected) => setPick((prev) => ({ ...prev, selected }))}
          onMatch={(items) => void matchPicked(items)}
          onClear={() => {
            forgetPicked(pick.items);
            setPick({ items: [], selected: new Set() });
          }}
        />
      )}

      {rows.length > 0 && (
        <>
          <CullMarksChoice
            total={photoCount(rows.filter((r) => r.status !== "done"))}
            rejected={photoCount(rows.filter((r) => isRejected(r) && r.status !== "done"))}
            value={cullOption}
            onChange={setCullOption}
            disabled={importing}
          />
          <div className="flex items-center gap-3 text-callout text-muted">
            <span>{metaLine(summaryParts)}</span>
            {(ownMatching > 0 || matchPaused) && (
              <Button variant="link" size="sm" onClick={() => pauseMatching(!matchPaused)}>
                {matchPaused ? t("import.rows.resumeMatching") : t("import.rows.pauseMatching")}
              </Button>
            )}
            {bulkKeys.length > 0 && !generalOnly && (
              <div className="flex items-center gap-2">
                <span>{t("import.rows.assignSelected", { count: bulkKeys.length })}</span>
                <div className="w-56">
                  <SpeciesPicker
                    placeholder={t("import.rows.typeSpecies")}
                    regionId={regionId}
                    onSelect={(r) => assignSpecies(bulkKeys, r)}
                  />
                </div>
              </div>
            )}
            <div className="ml-auto flex items-center gap-3">
              {lastBatch.length > 0 && (
                <Button variant="link" size="sm" onClick={() => void undoBatch(lastBatch)}>
                  {t("import.rows.undoLast", { count: uniqueCaptures(lastBatch).length })}
                </Button>
              )}
              {actionsTarget ? createPortal(importButton, actionsTarget) : importButton}
            </div>
          </div>

          <ImportSpaceNotice space={space} paused={paused} onContinue={continueAfterSpace} />
          <Tip id="import-keys" when={rows.some((r) => r.suggestions.length > 0)} className="mb-2" />
          <ImportEventCard events={importEvents} selected={selected} />
          <ImportPlaceGroups
            groups={groups}
            activeKey={activeRow?.key ?? null}
            regionId={regionId}
            onPlace={(keys, place) => stage(keys, { place })}
            onLabel={(keys, label) => stage(keys, { label })}
            thumb={rowThumb}
            groupNote={
              tripId
                ? undefined
                : (g) => {
                    const waiting = g.filter((r) => asksAboutTrip(r) && r.status !== "uploading");
                    const chosenId = waiting.find((r) => r.tripId)?.tripId;
                    const key = g[0].key;
                    if (waiting.length === 0 || (!chosenId && tripDismissed.has(key))) return null;
                    const keys = new Set(waiting.map((r) => r.key));
                    return (
                      <ImportTripNote
                        count={photoCount(waiting)}
                        trips={tripOffers[key] ?? []}
                        chosen={chosenId ? (offeredTrips[chosenId] ?? null) : null}
                        onAdd={(id) => stage([...keys], { tripId: id })}
                        onRemove={() => stage([...keys], { tripId: null })}
                        onDismiss={() => setTripDismissed((prev) => new Set(prev).add(key))}
                      />
                    );
                  }
            }
            renderRow={(row, place) => (
              <ReviewLine
                key={row.key}
                row={row}
                place={place}
                thumb={rowThumb(row)}
                selected={selected.has(row.key)}
                focused={focusedRowKey === row.key}
                isActive={row.key === activeRow?.key}
                highlightIndex={highlightIndex}
                regionId={regionId}
                presetSpecies={presetSpecies}
                cullOption={cullOption}
                actions={lineActions}
              />
            )}
          />
          <ImportSkipped
            rows={skippedRows}
            nameOf={(r) => r.file.name}
            thumb={rowThumb}
            onRemove={removeRows}
            onImportAnyway={importSkippedAnyway}
            onOpen={(r) => setPreviewKey(r.key)}
          />
        </>
      )}

      {previewIndex >= 0 && (
        <Lightbox
          slides={previewRows.map((r) => ({
            url: r.previewFromServer && r.rawPreviewUrl ? r.rawPreviewUrl : r.previewUrl,
            videoUrl: r.isVideo ? r.previewUrl : null,
            noPreview: r.previewFromServer && !r.rawPreviewUrl,
            caption: r.file.name,
            // Not in Lifer yet, so of the photo actions only these apply.
            menu:
              r.status === "uploading" || r.status === "done"
                ? undefined
                : (close: () => void) => (
                    <MenuPanel className="w-max min-w-44">
                      {!r.isVideo && (
                        <MenuItem
                          onSelect={() => {
                            close();
                            setPreviewKey(null);
                            review.openCompare(r.key);
                          }}
                        >
                          {t("import.review.compare")}
                        </MenuItem>
                      )}
                      <MenuItem
                        danger
                        onSelect={() => {
                          close();
                          removeRows([r.key]);
                        }}
                      >
                        {r.isVideo ? t("import.rows.removeVideo") : t("import.rows.removePhoto")}
                      </MenuItem>
                    </MenuPanel>
                  ),
          }))}
          index={previewIndex}
          onIndexChange={(i) => setPreviewKey(previewRows[i]?.key ?? null)}
          onClose={() => setPreviewKey(null)}
        />
      )}

      {review.compare && (
        <ImportCompareView
          rows={orderedRows}
          target={review.compare}
          regionId={regionId}
          photoUrl={(r) => (r.isVideo ? null : r.previewFromServer ? (r.rawPreviewUrl ?? null) : r.previewUrl)}
          nameOf={(r) => r.file.name}
          onConfirm={(keys, species) =>
            keys.length === 1 ? assignAndAdvance(keys[0], species) : assignSpecies(keys, species)
          }
          onNoAnimal={review.markNoAnimal}
          onClose={review.closeCompare}
          identifyAnimal={identifyAnimal}
        />
      )}
    </div>
  );
}
