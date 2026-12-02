import type { LibraryFilter } from "../store/browse";
import type { SpeciesFilter } from "../store/marks";
import { classesOf, type GroupId } from "../theme/groups";
import { SEAMLESS_FROM } from "../photos/pinch";

export type Show = SpeciesFilter;
export type Arrange =
  "fieldGuide" | "common" | "scientific" | "rarity" | "photographedFirst" | "seenFirst" | "targetsFirst";
export type GroupBy = "broad" | "family" | "none";
export type CardSize = "large" | "small" | "list";
/** A record filter as the desktop's: any, only these, or hide them. */
export type Trait = "any" | "only" | "hide";
/** Narrows photographed species by where their photos were taken. */
export type PhotosTaken = "anywhere" | "here" | "elsewhere";
/** The desktop's Include photos from: where a photo must be taken for its species to count as photographed. */
export type PhotographedIn = "anywhere" | "country" | "province";

export interface CollectionView {
  /** A kept region's key; null is Everywhere (the whole life list). */
  region: string | null;
  /** Regions chosen before, newest first, for the picker. */
  recent: string[];
  show: Show;
  arrange: Arrange;
  group: GroupBy;
  size: CardSize;
  /** Tiers to keep (with "unrated"), matched against the tier the card shows; empty keeps all. */
  tiers: string[];
  vagrant: Trait;
  photosTaken: PhotosTaken;
  /** Saved as a level, not a place, so it follows the region: on a country, "province" reads as the country. */
  photographedIn: PhotographedIn;
  needsBetter: boolean;
  year: string | null;
  /** Animal groups shown, any combination; empty shows all. */
  animals: GroupId[];
  showRarityTags: boolean;
  showGroupProgress: boolean;
  uncollectedColour: boolean;
  hideNames: boolean;
}

export const DEFAULT_VIEW: CollectionView = {
  region: null,
  recent: [],
  show: "all",
  arrange: "photographedFirst",
  group: "none",
  size: "large",
  tiers: [],
  vagrant: "any",
  photosTaken: "anywhere",
  photographedIn: "province",
  needsBetter: false,
  year: null,
  animals: [],
  showRarityTags: true,
  showGroupProgress: true,
  uncollectedColour: false,
  hideNames: false,
};

export const CLEARED_FILTERS: Partial<CollectionView> = {
  show: "all",
  tiers: [],
  vagrant: "any",
  photosTaken: "anywhere",
  needsBetter: false,
  year: null,
  animals: [],
};

/** A saved view from any version: the old vagrants switch becomes the three-way filter, and a view
 *  from when sections folded (it has `collapsed`) starts on the plain list the folding gave way to. */
export function loadView(
  saved: Partial<CollectionView> & { vagrants?: boolean; collapsed?: string[] },
): CollectionView {
  const { vagrants, collapsed, ...rest } = saved;
  return {
    ...DEFAULT_VIEW,
    ...(vagrants === false ? { vagrant: "hide" as const } : {}),
    ...rest,
    ...(collapsed ? { group: "none" as const } : {}),
  };
}

export const activeFilterCount = (v: CollectionView): number =>
  (v.show !== "all" ? 1 : 0) +
  (v.tiers.length ? 1 : 0) +
  (v.vagrant !== "any" ? 1 : 0) +
  (v.photosTaken !== "anywhere" ? 1 : 0) +
  (v.needsBetter ? 1 : 0) +
  (v.animals.length ? 1 : 0) +
  (v.year ? 1 : 0);

export interface GalleryView {
  columns: number;
  /** By date (month headings with the place) or one continuous grid. */
  layout: "date" | "continuous";
  aspect: boolean;
  featured: boolean;
  /** Animal groups shown, any combination; empty shows all. */
  groups: GroupId[];
  /** Photos whose only file is a RAW: shown, left out, or the only ones shown. */
  raw: "show" | "hide" | "only";
  /** Edited photos by whether a RAW sits behind them (RAW-only photos are never left out by this). */
  edited: "any" | "with" | "without";
  sort: "newest" | "oldest" | "rating";
  trip: string | null;
  year: string | null;
}

export const DEFAULT_GALLERY: GalleryView = {
  columns: 3,
  layout: "date",
  aspect: false,
  featured: false,
  groups: [],
  raw: "show",
  edited: "any",
  sort: "newest",
  trip: null,
  year: null,
};

export const CLEARED_GALLERY: Partial<GalleryView> = {
  featured: false,
  groups: [],
  raw: "show",
  edited: "any",
  trip: null,
  year: null,
};

export const galleryFilterCount = (v: GalleryView): number =>
  (v.featured ? 1 : 0) +
  (v.groups.length ? 1 : 0) +
  (v.raw !== "show" ? 1 : 0) +
  (v.edited !== "any" ? 1 : 0) +
  (v.trip ? 1 : 0) +
  (v.year ? 1 : 0);

/** A saved gallery view from before groups could be combined keeps its one group. */
export function loadGallery(saved: Partial<GalleryView> & { group?: GroupId | null }): Partial<GalleryView> {
  const { group, ...rest } = saved;
  return rest.groups === undefined && group ? { ...rest, groups: [group] } : rest;
}

/** The library query for a Gallery view; `videos` while paired, since they play from the hub. */
export const galleryFilter = (v: GalleryView, videos: boolean): LibraryFilter => ({
  featured: v.featured || undefined,
  taxonClasses: v.groups.length ? v.groups.flatMap(classesOf) : undefined,
  tripId: v.trip ?? undefined,
  year: v.year ?? undefined,
  raw: v.raw === "show" ? undefined : v.raw,
  edited: v.edited === "any" ? undefined : v.edited,
  sort: v.sort === "newest" ? undefined : v.sort,
  videos: videos || undefined,
});

/** Highest rated first isn't in date order, so it has no month headings, as the continuous layout chooses. */
export const seamless = (v: GalleryView): boolean => v.layout === "continuous" || v.sort === "rating";

/** 16 across is always one seamless grid too (the grid applies that itself, so a pinch can lay it out ahead). */
export const gridContinuous = (v: GalleryView): boolean => seamless(v) || (!v.aspect && v.columns >= SEAMLESS_FROM);
