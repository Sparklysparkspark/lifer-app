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
  const { view } = useViewMode();
  const [hasOtherMediaInLibrary, setHasOtherMediaInLibrary] = useState(false);
  // Null until known, so nothing flashes the empty state; empty means no photos in the view.
  const [hasPhotos, setHasPhotos] = useState<boolean | null>(null);
  useEffect(() => {
    api
      .get<{ hasVideo: boolean; hasAudio: boolean; hasPhotos: boolean }>("/gallery/has-video")
      .then((res) => {
        setHasOtherMediaInLibrary(res.hasVideo || res.hasAudio);
        setHasPhotos(res.hasPhotos);
      })
      .catch(ignore("Couldn't check for videos"));
  }, [view]);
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
  // Taxa the library actually has, so the taxon filter never offers an empty choice.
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
  // Animal count, rarity and shot type only mean something for Wildlife photos.
  const wildlifeShown = view === "wildlife" || (view === "all" && modes.includes("wildlife"));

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
    wildlifeShown,
    libraryEmpty: hasPhotos === false,
  };
}

export type GalleryFacets = ReturnType<typeof useGalleryFacets>;
