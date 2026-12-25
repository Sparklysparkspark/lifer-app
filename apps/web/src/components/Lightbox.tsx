import type { Mode } from "@lifer/shared";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { modeName } from "../lib/modeName";
import PhotoPlaceholder from "./PhotoPlaceholder";
import StarRating from "./StarRating";
import CaptureEditModal from "./CaptureEditModal";
import CoordinatesModal from "./CoordinatesModal";
import type { Appearance } from "@lifer/shared";
import { AppearanceBadges, AppearanceModal } from "./Appearance";
import { NO_APPEARANCE } from "../lib/appearance";
import { formatCoordinates } from "../lib/coordinates";
import TagEditor from "./TagEditor";
import { useRosterTagging } from "../pages/sports/useRosterTagging";
import type { SpeciesResult } from "./SpeciesPicker";
import Tip from "./Tip";
import { markDragBlocked } from "../lib/modalDragBlock";
import { tauriCurrentWindow } from "../lib/tauri";
import { useEscapeToClose } from "../hooks/useEscapeToClose";
import { useLatest } from "../hooks/useLatest";
import { isTypingTarget } from "../hooks/useKeyboardShortcuts";
import { matches, shortcutLabel, type KeyAction } from "../lib/keymap";
import { Tooltip } from "./Tooltip";
import ZoomPane from "./ZoomPane";
import PhotoArrows from "./PhotoArrows";
import WindowTitleBar from "./WindowTitleBar";
import { FIT, zoomView, type View } from "../lib/compareZoom";

const RATE_ACTIONS: KeyAction[] = ["rate1", "rate2", "rate3", "rate4", "rate5"];
// Shift+0 to 5: rate (0 clears) and move on, as in Lightroom.
const RATE_NEXT_ACTIONS: KeyAction[] = [
  "rateClearNext",
  "rate1Next",
  "rate2Next",
  "rate3Next",
  "rate4Next",
  "rate5Next",
];
import { useToast } from "../hooks/useToast";
import { useRevealFiles, useRevealOriginal } from "../hooks/useRevealOriginal";
import { useDropdownMenu } from "../hooks/useDropdownMenu";
import { fileNameOf } from "../lib/photoFilePaths";
import Menu from "./Menu";
import { useBurstScope } from "../hooks/useBurstScope";
import { useOpenInEditors } from "../hooks/useOpenInEditors";
import { useApiRoute } from "../lib/resource";
import { api, apiPath } from "../api/client";
import { errorMessage } from "../lib/errorMessage";
import { openExternal } from "../lib/openExternal";
import { formatDuration, formatNumber, formatTakenAt } from "../lib/format";
import { downloadWithToast } from "../lib/downloadFile";
import { ignore } from "../lib/ignore";
import { backStateFor } from "../lib/backLabel";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { sharpestShown } from "./ProgressiveImg";
import { previewFailed, previewLoaded, previewSrc } from "../lib/localPreviews";
import { useHdrPhoto } from "../lib/hdrViewer";
import { VersionStrip, usePhotoVersions } from "./PhotoVersions";
import { StackIcon } from "./PhotoTile";
import { countedVersions, openPhotoVersions, photoVersionsPanel, type PhotoVersion } from "../lib/photoVersions";
import { useKeyboardShortcuts } from "../hooks/useKeyboardShortcuts";
import PhotoMenu, { type PhotoMenuPhoto } from "./PhotoMenu";
import AddToAlbumModal from "./AddToAlbumModal";
import AdjustTimeDialog from "../pages/gallery/AdjustTimeDialog";
import { useDeleteCaptures } from "../hooks/useDeleteCaptures";
import { useModes } from "../hooks/useModes";
import VehicleChips, { type VehicleChipKeys } from "../pages/vehicles/VehicleChips";
import { splitFacet } from "../pages/vehicles/axes";

/** A slide's identity across reloads; trip slides carry no captureId, and their URL is per photo. */
function slideKey(slide: LightboxSlide | undefined): string | undefined {
  return slide && (slide.captureId ?? slide.url);
}

/** m:ss.cc, to the hundredth, so the saved frame is named exactly. */
function frameTimeLabel(seconds: number): string {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}.${String(Math.floor((seconds - whole) * 100)).padStart(2, "0")}`;
}

export interface LightboxSlide {
  url: string;
  /** Video slides play in a plain <video controls>; zoom and pan are image-only. */
  videoUrl?: string | null;
  /** A sound recording: its waveform is the picture, with a player under it. */
  audioUrl?: string | null;
  /** Video slides: where a frame is saved as a photo; adds frame stepping and "Save frame". */
  frameUrl?: string | null;
  /** A RAW file the browser can't decode: shows a badge instead of a broken <img>. */
  noPreview?: boolean;
  /** The photo's mode: a vehicle photo (with captureId) gets its chip row and Identify. */
  domain?: Mode | null;
  /** The photo's thumbnail: its sharpest copy already loaded shows at once while `url` decodes. */
  thumbUrl?: string | null;
  /** The photo's upright size. */
  width?: number | null;
  height?: number | null;
  caption?: string | null;
  /** 1-5 rating plus setter; shows the stars and lets the 1-5 keys rate the open slide. */
  rating?: number | null;
  onRate?: (rating: number | null) => void;
  /** Adds "Correct the ID", for the viewer's own photos. */
  /** `captureIds`: the photo's whole burst, when the page offers burstEdits and it's ticked. */
  onReassign?: (species: SpeciesResult, captureIds?: string[]) => void;
  /** The page applies coordinates and Correct the ID to many photos, so the dialogs offer the burst. */
  burstEdits?: boolean;
  /** The slide's photo, so "Correct the ID" can offer its likeliest other species. */
  captureId?: string;
  // Adds a "View species" link; omitted on the species page itself.
  speciesId?: string | null;
  /** Adds "Similar photos", a link to the photo's near-identical group. */
  similarHref?: string | null;
  // Carried through for callers that crop the slide (the species hero); Lightbox ignores them.
  focalX?: number | null;
  focalY?: number | null;
  info?: {
    cameraModel?: string | null;
    lens?: string | null;
    focalLengthMm?: number | string | null;
    aperture?: number | string | null;
    shutter?: string | null;
    iso?: number | null;
    takenAt?: string | null;
    /** takenAt is a true instant (see formatTakenAt); left out where the list doesn't say. */
    takenAtZoned?: boolean | null;
    durationSeconds?: number | string | null;
    /** Stored file locations (edited JPEG and any RAW), shown by file name. See photoFilePaths. */
    files?: string[];
    /** What a culling app marked it at import (lib/cullInfo.ts). */
    cull?: string | null;
    /** The photo's mode, named in the info line; set only in All. */
    mode?: Mode | null;
  } | null;
  tags?: string[] | null;
  onTagsChange?: (tags: string[]) => void;
  /** How the animal looks; with onAppearanceChange (and captureId) it can be set here. */
  appearance?: Appearance | null;
  onAppearanceChange?: (changes: Partial<Appearance>) => void;
  /** The photo's GPS point. With onChange (and captureId), it can be typed or cleared here. */
  coordinates?: {
    lat: number | null;
    lon: number | null;
    /** The photo has a region, so none is offered from the point. */
    hasRegion: boolean;
    onChange?: (
      point: { lat: number; lon: number } | null,
      region: { id: string; name: string } | null,
      captureIds?: string[],
    ) => void;
    /** Reloads the page after Undo of a burst's coordinates, which this one photo can't hand back. */
    onUndone?: () => void;
  } | null;
  /** When set, shows a download button for this slide. */
  download?: { url: string; filename: string } | null;
  /** After a change to the photo's versions, e.g. to reload the shown photo. */
  onVersionsChange?: () => void;
  /** After "Save frame" adds a photo, so the page behind lists it at once. */
  onFrameSaved?: () => void;
  /** The page's photo menu (a MenuPanel) for the viewer's ⋯ button; `close` closes it. */
  menu?: (close: () => void) => ReactElement;
  /** A library photo without a page menu: the viewer's ⋯ offers the standard PhotoMenu, its items
   *  following the slide's handlers (onRate, onReassign, coordinates.onChange, onDeleted, onChanged). */
  photo?: PhotoMenuPhoto;
  /** Adds Delete to the standard menu: the photo goes to Trash with Undo, and the page drops it. */
  onDeleted?: () => void;
  /** After a change made from the standard menu (date and time, Undo of a delete): reloads the page.
   *  Adds "Adjust date and time". */
  onChanged?: () => void;
}

const NO_SELECTION = { selectMode: false, selectedIds: new Set<string>(), setSelectedIds: () => {}, exit: () => {} };

// Neighbours kept decoded each way, and the most decoded pixels they may hold between them.
const PRELOAD_EACH_WAY = 2;
const PRELOAD_MAX_BYTES = 192 * 1024 * 1024;

/** Decodes the open photo off the main thread and keeps its neighbours decoded, so the viewer
 *  swaps its placeholder for a ready image and paging never shows an empty frame. Returns the
 *  URLs that are ready to draw. */
function useDecodedPhotos(slides: LightboxSlide[], index: number): ReadonlySet<string> {
  const [ready, setReady] = useState<ReadonlySet<string>>(() => new Set());
  const held = useRef(new Map<string, HTMLImageElement>());
  useEffect(() => {
    const images = held.current;
    const current = slides[index]?.url;
    const wanted = new Set<string>();
    // Open slide first, then +1, -1, +2, -2.
    for (let d = 0; d <= PRELOAD_EACH_WAY * 2; d++) {
      const s = slides[(index + (d % 2 ? (d + 1) / 2 : -d / 2) + slides.length * 3) % slides.length];
      if (s && !s.videoUrl && !s.audioUrl && !s.noPreview) wanted.add(s.url);
    }
    const drop = (url: string) => {
      images.get(url)!.src = "";
      images.delete(url);
    };
    // A dropped URL stays in `ready`: coming back to it skips the placeholder, as before preloading.
    for (const url of [...images.keys()]) if (!wanted.has(url)) drop(url);
    for (const url of wanted) {
      if (images.has(url)) continue;
      const img = new Image();
      // The open photo first; neighbours wait behind it on a slow link.
      img.fetchPriority = url === current ? "high" : "low";
      img.src = previewSrc(url);
      images.set(url, img);
      // A failed decode is marked ready too, so the <img> shows its own error.
      const done = () => {
        if (images.get(url) !== img) return;
        const bytes = [...images.values()].reduce((n, i) => n + i.naturalWidth * i.naturalHeight * 4, 0);
        if (bytes > PRELOAD_MAX_BYTES && url !== current) return drop(url);
        setReady((prev) => new Set(prev).add(url));
      };
      // jsdom has no decode().
      const decode = () => (typeof img.decode === "function" ? img.decode() : Promise.resolve());
      decode().then(
        () => {
          previewLoaded(img.src);
          done();
        },
        () => {
          // The desktop app's cached copy failed: the server's own then.
          if (images.get(url) !== img || !previewFailed(url, img.src)) return done();
          img.src = url;
          decode().then(done, done);
        },
      );
    }
  }, [slides, index]);
  useEffect(() => {
    const images = held.current;
    return () => {
      for (const img of images.values()) img.src = "";
      images.clear();
    };
  }, []);
  return ready;
}

// Full-size viewer with arrow navigation, zoom/pan, and a caption band for camera info and tags.
/** A stored file's name; when its folder can be shown on this computer it opens there (the full location on hover). */
function RevealFileName({ fileRef, revealable }: { fileRef: string; revealable: boolean }) {
  const reveal = useRevealOriginal()(revealable ? fileRef : null);
  const name = fileNameOf(fileRef);
  if (!reveal) return <span title={fileRef}>{name}</span>;
  return (
    // raw-control: a link in the caption, light on the dark backdrop. design-token: as the links above
    <button
      type="button"
      title={`${reveal.label}: ${fileRef}`}
      onClick={reveal.run}
      // design-token: as the links above
      className="underline decoration-white/40 hover:text-white"
    >
      {name}
    </button>
  );
}

/** The viewer's ⋯ menu: the page's own photo menu for the shown photo, so the viewer offers what
 *  the grid's tile menu does. In the corner, so it stays in fullscreen too. */
function LightboxMenu({ menu, buttonClass }: { menu: (close: () => void) => ReactElement; buttonClass: string }) {
  const { t } = useTranslation();
  const { openKey, setOpenKey, ref } = useDropdownMenu<true>();
  return (
    // Clicks in the menu, portaled or not, must not reach the backdrop that closes the viewer.
    <div onClick={(e) => e.stopPropagation()}>
      <Menu
        open={!!openKey}
        onToggle={() => setOpenKey(openKey ? null : true)}
        menuRef={ref}
        className="relative"
        contextMenu
        trigger={(props) => (
          <Tooltip content={{ label: t("ui.moreOptions") }}>
            {(tip) => (
              // raw-control: a lightbox overlay control, light on the dark backdrop.
              <button
                type="button"
                {...tip}
                {...props}
                ref={(el) => {
                  tip.ref?.(el);
                  if (typeof props.ref === "function") props.ref(el);
                  else if (props.ref) props.ref.current = el;
                }}
                className={buttonClass}
                aria-label={t("ui.moreOptions")}
              >
                ⋯
              </button>
            )}
          </Tooltip>
        )}
      >
        {menu(() => setOpenKey(null))}
      </Menu>
    </div>
  );
}

/** Show in Finder beside the file names, one per file, so it's found without the menu. */
function RevealFileButtons({ refs }: { refs: string[] }) {
  const { t } = useTranslation();
  return useRevealFiles(refs)
    .filter((r) => r.kind === "reveal")
    .map((r) => (
      <Tooltip key={r.label} content={{ label: t("lightbox.revealHint") }}>
        {(tip) => (
          // raw-control: a link in the caption, light on the dark backdrop. design-token: as the links above
          <button {...tip} type="button" onClick={r.run} className="ml-2 text-white/70 underline hover:text-white">
            {r.label}
          </button>
        )}
      </Tooltip>
    ));
}

export default function Lightbox({
  slides,
  index,
  onIndexChange,
  onClose,
  tagOptions,
  morphOptions,
  backLabel,
  total,
  footer,
  roster: rosterFirst,
}: {
  slides: LightboxSlide[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  /** Tag autocomplete for the caption band's TagEditor. */
  tagOptions?: string[];
  /** Morphs already used, offered in the Appearance dialog. */
  morphOptions?: string[];
  /** What the species page's back link calls this page, when it has a name (a trip's, an album's). */
  backLabel?: string;
  /** How many photos the page has in all, when only some are loaded as slides, so the counter
   *  agrees with the page's own count. */
  total?: number;
  /** Below the caption (the Gallery's burst strip). `follow(key)` names the photo the caller is
   *  about to show, so a change of slides in the same step lands on it. */
  footer?: (slide: LightboxSlide, follow: (key: string) => void) => ReactNode;
  /** The teams (and season) whose players the tag field suggests first: an event's own. */
  roster?: { firstTeamIds: readonly string[]; seasonId: string | null };
}) {
  // Arrows sit over the native video controls, and over the photo in fullscreen, so there they fade
  // out when the mouse idles and come back on any move.
  const toast = useToast();
  const { t } = useTranslation();
  // Naming a species needs Wildlife on.
  const modes = useModes();
  const wildlifeOn = modes.includes("wildlife");
  // The vehicle routes are only there with Vehicles on.
  const vehiclesOn = modes.includes("vehicles");
  const isVehicle = (s: LightboxSlide | undefined) => vehiclesOn && !!s?.captureId && s.domain === "vehicles";
  // A Sports photo's tag field offers the roster: names, #23 and =23=.
  const roster = useRosterTagging(
    modes.includes("sports") && !!slides[index]?.onTagsChange && slides[index]?.domain === "sports",
    rosterFirst?.firstTeamIds,
    rosterFirst?.seasonId ?? null,
  );
  const vehicleKeys = useRef<VehicleChipKeys | null>(null);
  const location = useLocation();
  const [controlsIdle, setControlsIdle] = useState(false);
  // shortcut: the caption offers the chosen editor only; the ⋯ menu lists them all.
  const { editors, openIn } = useOpenInEditors();
  const checklist = useApiRoute(
    slides[index]?.captureId ? apiPath("/captures/{id}/ebird", { id: slides[index].captureId }) : null,
  ).data?.checklists[0];
  // Each dialog holds the slide it opened on, so a reload that moves the slides can't retarget it.
  const [correcting, setCorrecting] = useState<LightboxSlide | null>(null);
  // A video the server can't play (RAW video, a codec it can't read): its poster and a note instead.
  const [unplayableVideo, setUnplayableVideo] = useState<string | null>(null);
  const [editingCoordinates, setEditingCoordinates] = useState<LightboxSlide | null>(null);
  const [editingAppearance, setEditingAppearance] = useState<LightboxSlide | null>(null);
  const coordinatesScope = useBurstScope(
    "coordinates",
    editingCoordinates?.burstEdits ? editingCoordinates.captureId : null,
    { has: (f) => f.lat != null, text: (count) => t("bursts.apply.haveCoordinates", { count }) },
  );
  const speciesScope = useBurstScope("species", correcting?.burstEdits ? correcting.captureId : null);
  // The standard menu's own dialogs, each on the slide it opened from.
  const [addingToAlbum, setAddingToAlbum] = useState<LightboxSlide | null>(null);
  const [adjustingTime, setAdjustingTime] = useState<LightboxSlide | null>(null);
  const dateScope = useBurstScope("date", adjustingTime?.burstEdits ? adjustingTime.captureId : null);
  const deleting = useRef<LightboxSlide | null>(null);
  const { deletePhoto, notWildlifePhoto } = useDeleteCaptures({
    select: NO_SELECTION,
    onDeleted: () => deleting.current?.onDeleted?.(),
    reload: () => deleting.current?.onChanged?.(),
  });
  const dialogOpen = !!(correcting || editingCoordinates || editingAppearance || addingToAlbum || adjustingTime);
  const idleTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);
  function resetIdleTimer() {
    setControlsIdle(false);
    if (idleTimeoutRef.current) clearTimeout(idleTimeoutRef.current);
    idleTimeoutRef.current = setTimeout(() => setControlsIdle(true), 1000);
  }
  // The idle state itself resets with the other per-slide state below; its timer stops here.
  useEffect(() => {
    if (idleTimeoutRef.current) clearTimeout(idleTimeoutRef.current);
  }, [index]);
  useEffect(
    () => () => {
      if (idleTimeoutRef.current) clearTimeout(idleTimeoutRef.current);
    },
    [],
  );
  // Tauri window fullscreen, since requestFullscreen() is unreliable in the frameless desktop
  // window; the DOM API is the fallback in a plain browser. `isFullscreen` is the viewer's own
  // edge-to-edge layout: when the window is already fullscreen (the user's choice, from the green
  // button or elsewhere), the viewer only switches its layout and never takes the window out.
  const [isFullscreen, setIsFullscreen] = useState(false);
  // True only while the viewer itself put the window into fullscreen, so only then does it undo it.
  const ownsWindowFullscreen = useRef(false);
  // The whole app is fullscreen already (the desktop window, or the browser page), so the viewer has
  // nothing to offer: its button hides unless it's what made the window fullscreen.
  const appFullscreen = useAppFullscreen();
  const canToggleFullscreen = isFullscreen || !appFullscreen;
  // Never rejects: a refused fullscreen request just leaves the layout as it was.
  async function toggleFullscreen() {
    const win = tauriCurrentWindow();
    try {
      if (isFullscreen) {
        setIsFullscreen(false);
        if (!ownsWindowFullscreen.current) return;
        ownsWindowFullscreen.current = false;
        if (win) await win.setFullscreen(false);
        else if (document.fullscreenElement) await document.exitFullscreen();
        return;
      }
      const alreadyFullscreen = win ? await win.isFullscreen().catch(() => false) : !!document.fullscreenElement;
      if (!alreadyFullscreen) {
        // Set before the await so closing mid-request still undoes it.
        ownsWindowFullscreen.current = true;
        try {
          if (win) await win.setFullscreen(true);
          else await document.documentElement.requestFullscreen();
        } catch (err) {
          ownsWindowFullscreen.current = false;
          throw err;
        }
      }
      setIsFullscreen(true);
      // Over the photo now, the controls fade until the mouse moves.
      resetIdleTimer();
    } catch (err) {
      ignore("Couldn't change fullscreen")(err);
    }
  }
  // Every close path leaves the viewer's fullscreen first so the window isn't stuck fullscreen.
  async function handleClose() {
    if (isFullscreen) await toggleFullscreen();
    onClose();
  }
  // Same for unmounting via navigation.
  useEffect(
    () => () => {
      if (!ownsWindowFullscreen.current) return;
      const win = tauriCurrentWindow();
      if (win) void win.setFullscreen(false);
      else if (document.fullscreenElement) void document.exitFullscreen();
    },
    [],
  );
  // Zoom and pan (ZoomPane does the gestures), reset on every slide change.
  const [view, setView] = useState<View>(FIT);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);
  // The title-bar drag region would otherwise swallow clicks on the top buttons.
  useEffect(() => {
    markDragBlocked(true);
    return () => markDragBlocked(false);
  }, []);
  // A missing file shows a placeholder for that slide only; navigation keeps working.
  const [imageFailed, setImageFailed] = useState(false);

  // The version on screen when the user switched away from the slide's own photo.
  const [versionId, setVersionId] = useState<string | null>(null);
  // A new slide starts unzoomed, with its controls showing and no failure carried over.
  const [shownIndex, setShownIndex] = useState(index);
  // The photo on screen and the slides it was found in. A rating or edit can re-sort or filter the
  // list under the viewer, so it follows the photo, not the position.
  const shown = useRef({ slides, key: slideKey(slides[index]) });
  const go = useCallback(
    (to: number) => {
      shown.current.key = slideKey(slides[to]);
      onIndexChange(to);
    },
    [slides, onIndexChange],
  );
  // Wraps at the ends, unless the page has more photos than it has loaded (`total`): then the step
  // past the last asks the page for index + 1, which it shows once that page is in.
  const step = useCallback(
    (by: 1 | -1) => {
      const to = index + by;
      if ((total ?? 0) > slides.length && (to < 0 || to >= slides.length)) {
        if (to >= slides.length) onIndexChange(to);
        return;
      }
      go((to + slides.length) % slides.length);
    },
    [index, total, slides.length, go, onIndexChange],
  );
  const follow = useCallback((key: string) => {
    shown.current.key = key;
  }, []);
  useLayoutEffect(() => {
    const { slides: before, key } = shown.current;
    shown.current.slides = slides;
    if (before === slides || slideKey(slides[index]) === key) {
      shown.current.key = slideKey(slides[index]);
      return;
    }
    // Gone: whatever now fills its place, or the last photo.
    const at = slides.findIndex((s) => slideKey(s) === key);
    const to = at >= 0 ? at : Math.min(index, slides.length - 1);
    if (to < 0) return;
    shown.current.key = slideKey(slides[to]);
    if (to !== index) onIndexChange(to);
  }, [slides, index, onIndexChange]);
  if (shownIndex !== index) {
    setShownIndex(index);
    setControlsIdle(false);
    setImageFailed(false);
    setView(FIT);
    setVersionId(null);
  }
  const current = slides[index];
  const { versions, groupCaptureId } = usePhotoVersions(
    current?.captureId && !current.videoUrl && !current.audioUrl ? current.captureId : null,
  );
  // The slide's own photo among its versions, and the one on screen.
  const ownVersion = versions.find((v) => v.photoId && current?.url.includes(v.photoId));
  const activeVersion = versions.find((v) => v.captureId === versionId) ?? ownVersion;
  function showVersion(next: PhotoVersion) {
    const from = activeVersion;
    setImageFailed(false);
    setVersionId(next.captureId === ownVersion?.captureId ? null : next.captureId);
    // Zoom stays put across versions of one size, so details compare in place.
    if (!from || from.width !== next.width || from.height !== next.height) setView(FIT);
  }
  function stepVersion(by: 1 | -1) {
    const at = versions.findIndex((v) => v.captureId === activeVersion?.captureId);
    showVersion(versions[(at + by + versions.length) % versions.length]);
  }
  // Any still photo: a photo without versions yet is the one to link to its original.
  const versionsPanelOpen = photoVersionsPanel.use() != null;
  useKeyboardShortcuts(
    {
      versionsShow: () => current?.captureId && openPhotoVersions(current.captureId, current.onVersionsChange),
      versionLinkTo: (e) => {
        e.preventDefault();
        if (current?.captureId && versions.length <= 1)
          openPhotoVersions(current.captureId, current.onVersionsChange, true);
      },
    },
    {
      enabled: !!current?.captureId && !current.videoUrl && !current.audioUrl && !versionsPanelOpen && !dialogOpen,
    },
  );

  const videoRef = useRef<HTMLVideoElement>(null);
  // Where the video stands, to name the exact frame "Save frame" would take.
  const [videoTime, setVideoTime] = useState(0);
  async function saveFrame(frameUrl: string, onSaved?: () => void) {
    const at = videoRef.current?.currentTime ?? 0;
    try {
      const res = await api.post<{ duplicate?: boolean }>(frameUrl, { atSeconds: at });
      toast.success(t(res.duplicate ? "lightbox.frameDuplicate" : "lightbox.frameSaved"));
      if (!res.duplicate) onSaved?.();
    } catch (err) {
      toast.error(errorMessage(err, t("lightbox.frameFailed")));
    }
  }

  // Escape leaves fullscreen first, then closes on a second press. Through the shared stack so a
  // dialog or menu opened over the lightbox closes before it does.
  const isTopLayer = useEscapeToClose(() => {
    if (isTypingTarget(document.activeElement)) {
      (document.activeElement as HTMLElement).blur();
      return;
    }
    if (isFullscreen) void toggleFullscreen();
    else onClose();
  });

  // The handler outlives renders; the ref keeps fullscreen toggling on the current state.
  const toggleFullscreenRef = useLatest(toggleFullscreen);
  const canToggleFullscreenRef = useLatest(canToggleFullscreen);
  const versionsRef = useLatest(versions);
  const stepVersionRef = useLatest(stepVersion);
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (dialogOpen || isTypingTarget(e.target) || e.defaultPrevented) return;
      // A dialog or another viewer over this one takes the keys (a Versions dialog's own viewer).
      if (!isTopLayer()) return;
      const slide = slides[index];
      const vehicle = vehiclesOn && !!slide?.captureId && slide.domain === "vehicles";
      const video = videoRef.current;
      const hasDuration = !!video && Number.isFinite(video.duration) && video.duration > 0;
      if (versionsRef.current.length > 1 && (matches(e, "versionNext") || matches(e, "versionPrevious"))) {
        e.preventDefault();
        stepVersionRef.current(matches(e, "versionNext") ? 1 : -1);
      } else if (matches(e, "zoomFit")) {
        e.preventDefault();
        setView(FIT);
      } else if (matches(e, "zoomIn") || matches(e, "zoomOut")) {
        e.preventDefault();
        const factor = matches(e, "zoomIn") ? 1.5 : 1 / 1.5;
        setView((v) => zoomView(v, v.scale * factor));
      } else if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      } else if (slide?.videoUrl && video && hasDuration && (matches(e, "skipBack") || matches(e, "skipForward"))) {
        e.preventDefault();
        video.currentTime = Math.max(
          0,
          Math.min(video.duration, video.currentTime + (matches(e, "skipForward") ? 10 : -10)),
        );
      } else if (slide?.frameUrl && video && (matches(e, "frameBack") || matches(e, "frameForward"))) {
        e.preventDefault();
        video.pause();
        // 30 steps a second: the file's own frame rate isn't known here.
        video.currentTime = Math.max(0, video.currentTime + (matches(e, "frameForward") ? 1 : -1) / 30);
      } else if (matches(e, "next")) step(1);
      else if (matches(e, "previous")) step(-1);
      else if (slide?.onRate && (matches(e, "rateClear") || RATE_ACTIONS.some((a) => matches(e, a)))) {
        const rating = RATE_ACTIONS.findIndex((a) => matches(e, a)) + 1;
        slide.onRate(rating === 0 || slide.rating === rating ? null : rating);
      } else if (slide?.onRate && RATE_NEXT_ACTIONS.some((a) => matches(e, a))) {
        const stars = RATE_NEXT_ACTIONS.findIndex((a) => matches(e, a));
        slide.onRate(stars === 0 ? null : stars);
        go(Math.min(index + 1, slides.length - 1));
      } else if (matches(e, "playPause") && slide?.videoUrl) {
        e.preventDefault();
        if (video) video.paused ? video.play() : video.pause();
      } else if (matches(e, "fullScreen") && canToggleFullscreenRef.current) {
        void toggleFullscreenRef.current();
      } else if (vehicle && matches(e, "changeSpecies")) vehicleKeys.current?.identify();
      // A focused chip or link takes Enter for itself.
      else if (vehicle && matches(e, "reviewConfirm") && !(e.target as Element).closest?.("button, a"))
        vehicleKeys.current?.acceptAll();
      else if (matches(e, "changeSpecies") && slide?.onReassign && slide.domain !== "sports") setCorrecting(slide);
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [
    index,
    slides,
    go,
    step,
    toggleFullscreenRef,
    canToggleFullscreenRef,
    dialogOpen,
    versionsRef,
    stepVersionRef,
    isTopLayer,
    vehiclesOn,
  ]);

  // The last photo can leave the list (an ID corrected in a filtered gallery): close rather than
  // leave an empty overlay holding the scroll lock. Keyed on the change, so it fires once.
  const slideMissing = slides.length === 0;
  const onCloseRef = useLatest(onClose);
  useEffect(() => {
    if (slideMissing) onCloseRef.current();
  }, [slideMissing, onCloseRef]);
  const decoded = useDecodedPhotos(slides, index);
  // Redraws after the desktop app's preview cache failed, to load from the server.
  const [, setFromServer] = useState(0);
  // Experimental, off by default: the HDR copy replaces the SDR image once it has decoded.
  const hdrUrl = useHdrPhoto(slides[index]?.url ?? "");

  const slide = slides[index];
  if (!slide) return null;
  // Until the full photo has decoded, the copy the grid already drew holds its place.
  // Another version of the photo, switched to in the viewer: the file actions and names follow it.
  const otherVersion = activeVersion && activeVersion !== ownVersion && activeVersion.photoId ? activeVersion : null;
  const versionUrl = otherVersion ? `/api/photos/${otherVersion.photoId}/display` : null;
  const files = otherVersion ? [otherVersion.fileName] : (slide.info?.files ?? []);
  const placeholder = !versionUrl && slide.thumbUrl && !decoded.has(slide.url) ? sharpestShown(slide.thumbUrl) : null;

  const cameraLine = [
    slide.info?.cameraModel,
    slide.info?.lens,
    slide.info?.focalLengthMm ? `${Math.round(Number(slide.info.focalLengthMm))}mm` : null,
    slide.info?.aperture ? `f/${slide.info.aperture}` : null,
    slide.info?.shutter,
    slide.info?.iso ? `ISO ${slide.info.iso}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const durationLabel = formatDuration(slide.info?.durationSeconds) || null;
  // When it was taken, as shot, after the caption; seconds and the offset on hover. A library
  // photo without one says so.
  const takenAt = slide.info?.takenAt;
  const takenLabel = takenAt
    ? formatTakenAt(takenAt, slide.info?.takenAtZoned)
    : slide.captureId && slide.info
      ? t("lightbox.noDate")
      : null;
  const takenTitle = takenAt ? formatTakenAt(takenAt, slide.info?.takenAtZoned, { full: true }) : undefined;
  // A photo named by its date (no species or place) shows that date once.
  const caption = slide.caption === takenLabel ? null : slide.caption;
  const vehicle = isVehicle(slide);
  // On a vehicle photo the details show as chips, so the tag editor keeps to plain tags.
  const facetTags = vehicle ? (slide.tags ?? []).filter((tag) => splitFacet(tag)) : [];
  const hasCaptionBand = !!(
    vehicle ||
    caption ||
    slide.speciesId ||
    slides.length > 1 ||
    cameraLine ||
    durationLabel ||
    takenLabel ||
    (slide.info?.files?.length ?? 0) > 0 ||
    !!slide.info?.cull ||
    !!slide.info?.mode ||
    slide.onTagsChange ||
    slide.onRate ||
    !!slide.onAppearanceChange ||
    slide.coordinates?.lat != null ||
    !!slide.coordinates?.onChange
  );
  // The page's own menu, or the standard one for a library photo, its items following the slide's handlers.
  const standard = slide.photo;
  const trash = (deleteRaw: boolean) => {
    deleting.current = slide;
    void deletePhoto(standard!.captureId, deleteRaw);
  };
  const slideMenu =
    slide.menu ??
    (standard &&
      ((close: () => void) => (
        <PhotoMenu
          photo={{
            ...standard,
            rating: slide.rating,
            speciesId: slide.speciesId ?? standard.speciesId,
            domain: standard.domain ?? slide.domain ?? undefined,
          }}
          onClose={close}
          speciesLinkState={backStateFor(location, t, backLabel)}
          onRate={slide.onRate}
          onCorrectId={slide.onReassign && (() => setCorrecting(slide))}
          onAddToAlbum={() => setAddingToAlbum(slide)}
          onSetLocation={slide.coordinates?.onChange && (() => setEditingCoordinates(slide))}
          onAdjustTime={slide.onChanged && (() => setAdjustingTime(slide))}
          onInatSent={slide.onChanged}
          onVersionsChange={slide.onVersionsChange ?? slide.onChanged}
          onDelete={slide.onDeleted && (() => trash(false))}
          onDeleteWithRaw={slide.onDeleted && (() => trash(true))}
        />
      )));
  // A dark see-through chip with a light rim, so the buttons read on a white photo and on black
  // alike. A fixed square with the glyph centred, so each is a circle whatever the character's
  // shape; 44px to touch on a phone. The arrows are PhotoArrows.
  const chipClass =
    // design-token: a scrim over any photo, as PhotoArrows' photo tone.
    "bg-black/55 text-white ring-1 ring-white/25 backdrop-blur-sm transition-colors hover:ring-white/60";
  const iconButtonClass = `flex h-11 w-11 items-center justify-center rounded-full text-body leading-none sm:h-8 sm:w-8 ${chipClass}`;

  const videoIdle = (!!slide.videoUrl || isFullscreen) && controlsIdle;
  const startPeekTimer = () => {
    if (slide.videoUrl || isFullscreen) resetIdleTimer();
  };
  // The controls and details step aside while a video plays untouched or the photo is zoomed in.
  const overlayFadeClass = videoIdle || view.scale > 1 ? "pointer-events-none opacity-0" : "opacity-100";
  // Outside fullscreen the photo shrinks to whatever the caption below leaves, rather than taking a
  // fixed share of the window and pushing past its top on a short one.
  const mediaClass = isFullscreen ? "h-full max-h-full w-full max-w-full" : "min-h-0 max-w-full";

  // On document.body, like Modal: an ancestor with a transform or filter (the species page's photo)
  // would otherwise size this fixed layer to itself instead of the window.
  return createPortal(
    <div
      data-overlay
      data-context-menu
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={t("lightbox.label")}
      tabIndex={-1}
      className={`fixed inset-0 z-50 bg-surround outline-none ${videoIdle ? "cursor-none" : ""}`}
      onClick={handleClose}
      onMouseMove={startPeekTimer}
      // Tabbing to a faded control shows them all again.
      onFocus={startPeekTimer}
    >
      <div
        // A video keeps a band clear above it: WebKit puts its volume and picture-in-picture
        // controls in the video's top corner, under the viewer's own buttons otherwise.
        className={`relative flex h-full w-full flex-col items-center justify-center overflow-hidden ${
          // pt-14: clear of the download, fullscreen and close buttons along the top (taller to touch on a phone).
          slide.videoUrl ? "px-4 py-16" : isFullscreen ? "" : "px-4 pb-4 pt-16 sm:pt-14"
        }`}
      >
        {/* The mac window's traffic lights get a drag strip of their own; the photo starts below it. */}
        <WindowTitleBar dark className="absolute inset-x-0 top-0" />
        <div
          className={`absolute right-4 top-4 z-10 flex items-center gap-2 transition-opacity duration-300 ${overlayFadeClass}`}
        >
          {versions.length > 1 && slide.captureId && (
            <Tooltip content={{ label: t("versions.manage"), shortcut: shortcutLabel("versionsShow") }}>
              {(tip) => (
                // raw-control: a lightbox overlay control, light on the dark backdrop.
                <button
                  {...tip}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openPhotoVersions(slide.captureId!, slide.onVersionsChange);
                  }}
                  className={`flex h-11 items-center gap-1.5 rounded-full px-3 text-footnote sm:h-8 ${chipClass}`}
                >
                  <StackIcon className="h-3.5 w-3.5" />
                  {/* A RAW behind its edit can be switched to but isn't counted as a version. */}
                  {countedVersions(versions) > 1
                    ? t("versions.badge", { count: countedVersions(versions) })
                    : t("versions.manage")}
                </button>
              )}
            </Tooltip>
          )}
          {slide.download && (
            <Tooltip content={{ label: t("lightbox.download") }}>
              {(tip) => (
                // raw-control: a lightbox overlay control, light on the dark backdrop.
                <button
                  {...tip}
                  onClick={(e) => {
                    e.stopPropagation();
                    const { url, filename } = slide.download!;
                    void downloadWithToast(toast, url, filename);
                  }}
                  className={iconButtonClass}
                  aria-label={t("lightbox.download")}
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="h-[1.125rem] w-[1.125rem]"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14" />
                  </svg>
                </button>
              )}
            </Tooltip>
          )}
          {canToggleFullscreen && (
            <Tooltip
              content={{
                label: isFullscreen ? t("lightbox.exitFullscreen") : t("lightbox.enterFullscreen"),
                shortcut: shortcutLabel("fullScreen"),
              }}
            >
              {(tip) => (
                // raw-control: a lightbox overlay control, light on the dark backdrop.
                <button
                  {...tip}
                  onClick={(e) => {
                    e.stopPropagation();
                    void toggleFullscreen();
                  }}
                  className={iconButtonClass}
                  aria-label={isFullscreen ? t("lightbox.exitFullscreen") : t("lightbox.enterFullscreen")}
                >
                  {isFullscreen ? "⤢" : "⛶"}
                </button>
              )}
            </Tooltip>
          )}
          {/* Another version shown here is not the photo the menu acts on. */}
          {!otherVersion && slideMenu && <LightboxMenu menu={slideMenu} buttonClass={iconButtonClass} />}
          <Tooltip content={{ label: t("lightbox.close"), shortcut: shortcutLabel("backToGrid") }}>
            {(tip) => (
              // raw-control: a lightbox overlay control, light on the dark backdrop.
              <button {...tip} onClick={handleClose} className={iconButtonClass} aria-label={t("lightbox.close")}>
                ×
              </button>
            )}
          </Tooltip>
        </div>

        {slides.length > 1 && (
          <PhotoArrows
            wide
            // design-token: the corner buttons' light rim, so the arrows read on a black photo too.
            className={`min-h-11 min-w-11 ring-1 ring-white/25 sm:min-h-0 sm:min-w-0 ${overlayFadeClass}`}
            onPrevious={() => step(-1)}
            onNext={() => step(1)}
            previousLabel={t("lightbox.previous")}
            nextLabel={t("lightbox.next")}
          />
        )}

        {slide.audioUrl ? (
          <div className="flex w-full max-w-3xl flex-col items-center gap-4" onClick={(e) => e.stopPropagation()}>
            <img src={slide.url} alt="" draggable={false} className="max-h-[60vh] w-full object-contain" />
            <audio key={slide.audioUrl} src={slide.audioUrl} controls className="w-full" />
          </div>
        ) : slide.videoUrl && unplayableVideo === slide.videoUrl ? (
          <div className="flex w-full max-w-3xl flex-col items-center gap-3" onClick={(e) => e.stopPropagation()}>
            <img src={slide.url} alt="" draggable={false} className="max-h-[60vh] w-full object-contain" />
            {/* design-token: light text on the viewer's dark backdrop, as its other captions. */}
            <p className="text-callout text-white/70">{t("lightbox.videoUnplayable")}</p>
          </div>
        ) : slide.videoUrl ? (
          <video
            key={slide.videoUrl}
            ref={videoRef}
            src={slide.videoUrl}
            poster={slide.url}
            controls
            // Our own fullscreen button only: the native one detaches the video from this layout.
            controlsList="nofullscreen"
            // No autoPlay: unmuted autoplay is blocked here and leaves the play control disabled.
            className={`${mediaClass} object-contain`}
            onClick={(e) => e.stopPropagation()}
            onSeeked={(e) => setVideoTime(e.currentTarget.currentTime)}
            onPause={(e) => setVideoTime(e.currentTarget.currentTime)}
            onError={() => setUnplayableVideo(slide.videoUrl ?? null)}
          />
        ) : slide.noPreview ? (
          <div
            className="flex h-64 w-64 flex-col items-center justify-center gap-2 rounded-panel bg-white/10 text-white/70"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="text-footnote font-medium uppercase tracking-wide">RAW</span>
            <span className="text-footnote">{t("lightbox.noPreview")}</span>
          </div>
        ) : imageFailed ? (
          <PhotoPlaceholder className="h-64 w-64" onClick={(e) => e.stopPropagation()} />
        ) : (
          // The frame takes the room the caption leaves, so paging never shifts the layout.
          <ZoomPane
            view={view}
            onViewChange={setView}
            onBackdropClick={() => void handleClose()}
            className={isFullscreen ? "h-full w-full" : "min-h-0 w-full flex-1"}
          >
            <img
              src={previewSrc(versionUrl ?? hdrUrl ?? placeholder ?? slide.url)}
              alt=""
              draggable={false}
              fetchPriority="high"
              className="h-full w-full object-contain"
              onError={(e) => {
                if (previewFailed(versionUrl ?? hdrUrl ?? placeholder ?? slide.url, e.currentTarget.src))
                  setFromServer((n) => n + 1);
                else if (!placeholder) setImageFailed(true);
              }}
            />
          </ZoomPane>
        )}

        {hasCaptionBand && (isFullscreen ? !!slide.videoUrl : true) && (
          <div
            className={
              isFullscreen
                ? `absolute inset-x-0 bottom-12 z-10 bg-gradient-to-t from-black/70 to-transparent px-4 pb-2 pt-8 text-center text-callout text-white/70 transition-opacity duration-300 ${overlayFadeClass}`
                : `mt-3 w-full max-w-3xl shrink-0 text-center text-callout text-white/70 transition-opacity duration-300 ${overlayFadeClass}`
            }
            onClick={(e) => e.stopPropagation()}
          >
            {/* Ratings only exist on your own photos, so reference photos skip the tip. */}
            <Tip id="viewer-keys" dark takeOver when={!!slide.onRate} className="mb-2 text-left" />
            {/* Kept to a few lines so the photo above gets the height on a small window. */}
            {(caption ||
              takenLabel ||
              durationLabel ||
              slide.speciesId ||
              slide.similarHref ||
              slide.onReassign ||
              slide.frameUrl ||
              (slide.captureId && editors[0])) && (
              // A file name with no spaces breaks anywhere rather than running off the window.
              // design-token: white on the viewer's dark surround, as before.
              <p className="text-white wrap-anywhere">
                {caption}
                {caption && takenLabel && " · "}
                {takenLabel && (
                  <span title={takenTitle} className="whitespace-nowrap">
                    {takenLabel}
                  </span>
                )}
                {(caption || takenLabel) && durationLabel && " · "}
                {durationLabel}
                {slide.speciesId && (
                  <>
                    {/* design-token: caption text on the dark surround, as the links below */}
                    {(caption || takenLabel || durationLabel) && <span className="text-white/40"> · </span>}
                    <Link
                      to={`/species/${slide.speciesId}`}
                      state={backStateFor(location, t, backLabel)}
                      className="text-white/70 underline hover:text-white"
                    >
                      {t("lightbox.viewSpecies")}
                    </Link>
                  </>
                )}
                {slide.similarHref && (
                  <>
                    <span className="text-white/40"> · </span>
                    {/* The group opens behind the viewer, so the viewer closes. */}
                    <Link
                      to={slide.similarHref}
                      onClick={() => void handleClose()}
                      className="text-white/70 underline hover:text-white"
                    >
                      {t("lightbox.similar")}
                    </Link>
                  </>
                )}
                {slide.onReassign && wildlifeOn && !vehicle && slide.domain !== "sports" && (
                  <>
                    <span className="text-white/40"> · </span>
                    {/* raw-control: a link in the caption, light on the dark backdrop. */}
                    <button
                      type="button"
                      onClick={() => setCorrecting(slide)}
                      className="text-white/70 underline hover:text-white"
                    >
                      {slide.speciesId === null ? t("photoMenu.identify") : t("captureEdit.reassign.title")}
                    </button>
                  </>
                )}
                {slide.frameUrl && slide.videoUrl && (
                  <>
                    {/* design-token: caption text on the dark surround, as the links above */}
                    <span className="text-white/40"> · </span>
                    {/* raw-control: a link in the caption, light on the dark backdrop. design-token: as above */}
                    <button
                      type="button"
                      onClick={() => void saveFrame(slide.frameUrl!, slide.onFrameSaved)}
                      // design-token: as the links above
                      className="text-white/70 underline hover:text-white"
                    >
                      {t("lightbox.saveFrame", { time: frameTimeLabel(videoTime) })}
                    </button>
                  </>
                )}
                {checklist && (
                  <>
                    {/* design-token: caption text on the dark surround, as the links above */}
                    <span className="text-white/40"> · </span>
                    {/* raw-control: a link in the caption, light on the dark backdrop. design-token: as above */}
                    <button
                      type="button"
                      onClick={() => openExternal(checklist.url)}
                      // design-token: as the links above
                      className="text-white/70 underline hover:text-white"
                    >
                      {t("lightbox.ebirdChecklist")}
                    </button>
                  </>
                )}
                {slide.captureId && editors[0] && (
                  <>
                    {/* design-token: caption text on the dark surround, as the links above */}
                    <span className="text-white/40"> · </span>
                    {/* raw-control: a link in the caption, light on the dark backdrop. design-token: as above */}
                    <button
                      type="button"
                      onClick={() =>
                        openIn(
                          editors[0],
                          otherVersion?.photoId
                            ? { photoIds: [otherVersion.photoId] }
                            : { captureIds: [slide.captureId!] },
                        )
                      }
                      // design-token: as the links above
                      className="text-white/70 underline hover:text-white"
                    >
                      {t("openIn.item", { name: editors[0].name })}
                    </button>
                  </>
                )}
              </p>
            )}
            {slide.onRate && (
              <div className="mt-1 flex justify-center">
                <StarRating rating={slide.rating ?? null} onRate={slide.onRate} size="text-body" />
              </div>
            )}
            {(slide.onAppearanceChange || slide.appearance) && (
              <div className="mt-1 flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
                <AppearanceBadges dark appearance={slide.appearance} className="justify-center" />
                {slide.onAppearanceChange && slide.captureId && (
                  // raw-control: a link in the caption, light on the dark backdrop. design-token: as the links above
                  <button
                    type="button"
                    onClick={() => setEditingAppearance(slide)}
                    // design-token: as the links above
                    className="text-footnote text-white/70 underline hover:text-white"
                  >
                    {Object.values(slide.appearance ?? {}).some(Boolean) ? t("appearance.edit") : t("appearance.add")}
                  </button>
                )}
              </div>
            )}
            {(cameraLine || slide.info?.cull || slide.info?.mode) && (
              <p className="mt-0.5 text-footnote text-white/50">
                {[slide.info?.mode && modeName(t, slide.info.mode), cameraLine, slide.info?.cull]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
            {files.length > 0 && (
              // Selectable, with the full stored location on hover, for finding the file yourself.
              <p className="mt-0.5 select-text text-footnote text-white/50" onClick={(e) => e.stopPropagation()}>
                {files.map((ref, i) => (
                  <span key={ref}>
                    {i > 0 && " · "}
                    <RevealFileName fileRef={ref} revealable={!otherVersion} />
                  </span>
                ))}
                {!otherVersion && <RevealFileButtons refs={files} />}
              </p>
            )}
            {versions.length > 1 && groupCaptureId && activeVersion && (
              <VersionStrip
                versions={versions}
                groupCaptureId={groupCaptureId}
                activeId={activeVersion.captureId}
                onSelect={showVersion}
                onChange={slide.onVersionsChange}
              />
            )}
            {slide.coordinates && (slide.coordinates.lat != null || slide.coordinates.onChange) && (
              <p className="mt-0.5 text-footnote text-white/50">
                {slide.coordinates.lat != null && slide.coordinates.lon != null && (
                  <span className="select-text">{formatCoordinates(slide.coordinates.lat, slide.coordinates.lon)}</span>
                )}
                {slide.coordinates.onChange && slide.captureId && (
                  <>
                    {slide.coordinates.lat != null && <span className="text-white/40"> · </span>}
                    {/* raw-control: a link in the caption, light on the dark backdrop. */}
                    <button
                      type="button"
                      onClick={() => setEditingCoordinates(slide)}
                      className="text-white/70 underline hover:text-white"
                    >
                      {slide.coordinates.lat != null ? t("coordinates.edit") : t("coordinates.add")}
                    </button>
                  </>
                )}
              </p>
            )}
            {vehicle && (
              <VehicleChips
                key={slide.captureId}
                captureId={slide.captureId!}
                keys={vehicleKeys}
                onChanged={slide.onChanged ?? slide.onVersionsChange}
              />
            )}
            {(slide.onTagsChange || slides.length > 1) && (
              <div className="mt-1.5 flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
                {slide.onTagsChange && (
                  <TagEditor
                    compact
                    dark
                    tags={vehicle ? (slide.tags ?? []).filter((tag) => !splitFacet(tag)) : (slide.tags ?? [])}
                    onChange={vehicle ? (tags) => slide.onTagsChange!([...tags, ...facetTags]) : slide.onTagsChange}
                    existingTags={tagOptions}
                    {...roster}
                  />
                )}
                {slides.length > 1 && (
                  <span className="text-footnote text-white/40">
                    {formatNumber(index + 1)} / {formatNumber(Math.max(total ?? 0, slides.length))}
                  </span>
                )}
              </div>
            )}
          </div>
        )}
        {footer && !isFullscreen && (
          <div
            className={`w-full max-w-5xl shrink-0 text-center transition-opacity duration-300 ${overlayFadeClass}`}
            onClick={(e) => e.stopPropagation()}
          >
            {/* eslint-disable-next-line react-hooks/refs -- follow only writes the ref, from the footer's click and key handlers */}
            {footer(slide, follow)}
          </div>
        )}
      </div>
      {/* Clicks inside the dialog would otherwise reach the viewer's click-to-close. */}
      {correcting?.onReassign && (
        <div onClick={(e) => e.stopPropagation()}>
          <CaptureEditModal
            edit="reassign"
            capture={{ captureId: correcting.captureId, tags: [] }}
            tagOptions={[]}
            onTagsChange={() => {}}
            onReassign={(species) =>
              correcting.onReassign!(species, speciesScope.ids[0] ? speciesScope.ids : undefined)
            }
            onNotWildlife={
              correcting.onDeleted && correcting.captureId
                ? () => {
                    deleting.current = correcting;
                    void notWildlifePhoto(correcting.captureId!);
                  }
                : undefined
            }
            scope={speciesScope.control}
            onClose={() => setCorrecting(null)}
          />
        </div>
      )}
      {editingAppearance?.onAppearanceChange && editingAppearance.captureId && (
        <div onClick={(e) => e.stopPropagation()}>
          <AppearanceModal
            captureIds={[editingAppearance.captureId]}
            initial={editingAppearance.appearance ?? NO_APPEARANCE}
            morphOptions={morphOptions}
            onSaved={editingAppearance.onAppearanceChange}
            onClose={() => setEditingAppearance(null)}
          />
        </div>
      )}
      {addingToAlbum?.captureId && (
        <div onClick={(e) => e.stopPropagation()}>
          <AddToAlbumModal captureIds={[addingToAlbum.captureId]} onClose={() => setAddingToAlbum(null)} />
        </div>
      )}
      {adjustingTime?.captureId && adjustingTime.onChanged && (
        <div onClick={(e) => e.stopPropagation()}>
          <AdjustTimeDialog
            captureIds={dateScope.ids.length > 0 ? dateScope.ids : [adjustingTime.captureId]}
            scope={dateScope.control}
            onClose={() => setAdjustingTime(null)}
            onChanged={adjustingTime.onChanged}
          />
        </div>
      )}
      {editingCoordinates?.coordinates?.onChange && editingCoordinates.captureId && (
        <div onClick={(e) => e.stopPropagation()}>
          <CoordinatesModal
            captureIds={coordinatesScope.ids.length > 0 ? coordinatesScope.ids : [editingCoordinates.captureId]}
            lat={editingCoordinates.coordinates.lat}
            lon={editingCoordinates.coordinates.lon}
            suggestRegion={!editingCoordinates.coordinates.hasRegion}
            scope={coordinatesScope.control}
            onUndone={coordinatesScope.ids.length > 1 ? editingCoordinates.coordinates.onUndone : undefined}
            onSaved={(point, region) =>
              editingCoordinates.coordinates!.onChange!(
                point,
                region,
                coordinatesScope.ids[0] ? coordinatesScope.ids : undefined,
              )
            }
            onClose={() => setEditingCoordinates(null)}
          />
        </div>
      )}
    </div>,
    document.body,
  );
}

/** Lets any thumbnail open full size: `viewer.open(slides, index)` from its click, and render
 *  `viewer.node` once anywhere in the component (the viewer portals to the page's top). */
export function useLightbox(): {
  open: (slides: LightboxSlide[], index?: number) => void;
  node: ReactNode;
} {
  const [shown, setShown] = useState<{ slides: LightboxSlide[]; index: number } | null>(null);
  const open = useCallback((slides: LightboxSlide[], index = 0) => {
    if (slides.length > 0) setShown({ slides, index: Math.min(Math.max(index, 0), slides.length - 1) });
  }, []);
  const node = shown ? (
    <Lightbox
      slides={shown.slides}
      index={shown.index}
      onIndexChange={(index) => setShown((s) => s && { ...s, index })}
      onClose={() => setShown(null)}
    />
  ) : null;
  return { open, node };
}

/** Whether the app itself is fullscreen: the desktop window (main.tsx marks <html data-fullscreen>)
 *  or, in a browser, the page. */
function useAppFullscreen(): boolean {
  const read = () => document.documentElement.hasAttribute("data-fullscreen") || !!document.fullscreenElement;
  const [fullscreen, setFullscreen] = useState(read);
  useEffect(() => {
    const sync = () => setFullscreen(read());
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-fullscreen"] });
    document.addEventListener("fullscreenchange", sync);
    return () => {
      observer.disconnect();
      document.removeEventListener("fullscreenchange", sync);
    };
  }, []);
  return fullscreen;
}
