import type { TFunction } from "i18next";
// The two bar controls the Collection and the Gallery share, as the desktop's: a View menu for how the
// list looks, and a Filters button for what it shows, with the number of filters on as its badge.
import type { BarItem, MenuEntry } from "../navigation/useHeader";
import type { GalleryView } from "./model";

type T = TFunction;

export const viewAndFilters = (t: T, view: MenuEntry[], filtersOn: number, openFilters: () => void): BarItem[] => [
  { type: "menu", key: "view", label: t("collection.view"), icon: "view", items: view },
  {
    type: "button",
    key: "filters",
    label: filtersOn ? t("collection.filtersOn", { n: filtersOn }) : t("collection.filters"),
    icon: "filter",
    badge: filtersOn ? String(filtersOn) : undefined,
    onPress: openFilters,
  },
];

/** Checkmarked choices for a View submenu. */
export const choices = <V>(values: V[], current: V, label: (v: V) => string, set: (v: V) => void): MenuEntry[] =>
  values.map((v) => ({ type: "action", label: label(v), checked: v === current, onPress: () => set(v) }));

/** An on and off View option, shown with a checkmark when on. */
export const toggle = (label: string, on: boolean, set: (on: boolean) => void): MenuEntry => ({
  type: "action",
  label,
  checked: on,
  onPress: () => set(!on),
});

/** The View menu of a photo grid: the Gallery's, and an album's or trip's. */
export const photoViewMenu = (t: T, view: GalleryView, update: (patch: Partial<GalleryView>) => void): MenuEntry[] => [
  {
    type: "submenu",
    label: t("gallery.layout"),
    inline: true,
    items: choices(
      ["date", "continuous"] as const,
      view.layout,
      (l) => t(l === "date" ? "gallery.layoutDate" : "gallery.layoutContinuous"),
      (layout) => update({ layout }),
    ),
  },
  toggle(t("gallery.aspect"), view.aspect, (aspect) => update({ aspect })),
];
