import { useEffect, useMemo, useState } from "react";
import { ALL_TAXON_CLASSES } from "@lifer/shared";
import { api, type ApiResponse } from "../../api/client";
import { useSettings } from "../../hooks/useSettings";
import { useModes } from "../../hooks/useModes";
import { useViewMode } from "../../hooks/useViewMode";
import { ignore } from "../../lib/ignore";
import type { AppearanceKind } from "./types";

/** The Sports filter's choices: the events, seasons, sports and facet tags the view's Sports photos
 *  hold, each with its photo count. */
export type SportsFacets = ApiResponse<"/gallery/sports">;

/** Each appearance value the library holds, with its photo count. */
export type AppearanceFacets = Record<AppearanceKind, ReadonlyArray<{ value: string; count: number }>>;

// One empty list, so the grid's grouping isn't redone on every render while settings load.
const NO_NAMING_STYLES: string[] = [];

// What the whole library holds, so the filters only offer choices that can match something.
export function useGalleryFacets() {
  // Only offer the media filter when the library has a video or recording at all.
  const [hasOtherMediaInLibrary, setHasOtherMediaInLibrary] = useState(false);
  useEffect(() => {
    api
      .get<{ hasVideo: boolean; hasAudio: boolean }>("/gallery/has-video")
      .then((res) => setHasOtherMediaInLibrary(res.hasVideo || res.hasAudio))
      .catch(ignore("Couldn't check for videos"));
  }, []);
  // Photos imported hidden (a culling app rejected them), so the "Hidden" filter only shows when
  // there are some. Re-read after an unhide.
  const [hiddenCount, setHiddenCount] = useState(0);
  const [hiddenCountVersion, setHiddenCountVersion] = useState(0);
  useEffect(() => {
    api
      .get<{ count: number }>("/captures/hidden-count")
      .then((res) => setHiddenCount(res.count))
      .catch(ignore("Couldn't load gallery filters"));
  }, [hiddenCountVersion]);
  // Taxa the library actually has, so the taxon filter never offers an empty choice. An empty set
  // also means the library has no photos at all.
  const [availableTaxa, setAvailableTaxa] = useState<Set<string> | null>(null);
  useEffect(() => {
    api
      .get<{ taxa: string[] }>("/gallery/taxa")
      .then((res) => setAvailableTaxa(new Set(res.taxa)))
      .catch(ignore("Couldn't load gallery filters"));
  }, []);
  // Other Taxa classes (e.g. "insecta") get their own pills beside the built-in classes.
  const otherTaxaClasses = useMemo(
    () => [...(availableTaxa ?? [])].filter((tc) => !(ALL_TAXON_CLASSES as string[]).includes(tc)).sort(),
    [availableTaxa],
  );
  const { settings } = useSettings();
  const namingStyles = settings?.speciesNamingStyles ?? NO_NAMING_STYLES;
  // Region filter offers only regions that have photos.
  const [regionsWithPhotos, setRegionsWithPhotos] = useState<Set<string> | null>(null);
  useEffect(() => {
    api
      .get<{ regionIds: string[] }>("/gallery/regions-with-photos")
      .then((res) => setRegionsWithPhotos(new Set(res.regionIds)))
      .catch(ignore("Couldn't load gallery filters"));
  }, []);
  const [appearance, setAppearance] = useState<AppearanceFacets | null>(null);
  useEffect(() => {
    api.get<AppearanceFacets>("/gallery/appearance").then(setAppearance).catch(ignore("Couldn't load gallery filters"));
  }, []);
  // Only asked for where Sports photos can show: the Sports view, or All with Sports on.
  const { view } = useViewMode();
  const modes = useModes();
  const sportsShown = view === "sports" || (view === "all" && modes.includes("sports"));
  const [sportsOf, setSportsOf] = useState<{ view: string; facets: SportsFacets } | null>(null);
  useEffect(() => {
    if (!sportsShown) return;
    api
      .get<SportsFacets>("/gallery/sports")
      .then((facets) => setSportsOf({ view, facets }))
      .catch(ignore("Couldn't load gallery filters"));
  }, [sportsShown, view]);
  const sports = sportsShown && sportsOf?.view === view ? sportsOf.facets : null;

  return {
    hiddenCount,
    refreshHiddenCount: () => setHiddenCountVersion((v) => v + 1),
    hasOtherMediaInLibrary,
    availableTaxa,
    otherTaxaClasses,
    namingStyles,
    regionsWithPhotos,
    appearance,
    sports,
    // Taxa are Wildlife's only, so Sports photos in events or with tags count too.
    libraryEmpty:
      availableTaxa !== null &&
      availableTaxa.size === 0 &&
      !(sports && (sports.event.length > 0 || sports.facet.length > 0)),
  };
}

export type GalleryFacets = ReturnType<typeof useGalleryFacets>;
