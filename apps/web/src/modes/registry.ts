import type { Mode } from "@lifer/shared";

/** What the app shows: every mode that's on (`all`), or one mode. */
export type View = "all" | Mode;

/** The main pages a view's sidebar and top bar list. */
export type NavItem =
  | "collection"
  | "vehicles"
  | "events"
  | "teams"
  | "gallery"
  | "library"
  | "map"
  | "albums"
  | "stats"
  | "review"
  | "inaturalist";

export interface ViewEntry {
  /** Its symbol in the sidebar's icon set (AppSidebar's ICONS). */
  symbol: "all" | Mode;
  /** The i18n key of its name. */
  label: string;
  /** Where it opens. */
  home: string;
  items: readonly NavItem[];
  /** Path prefixes of the pages that belong to it: opening one switches to it. */
  owns: readonly string[];
  /** The i18n key of the photo search's placeholder, with an example that fits the view. */
  searchExample: string;
}

// One entry per view with pages in this build; a new mode adds its entry here. The accent comes
// from theme.css's data-mode rule of the same id (All keeps the app's own).
export const VIEWS: Partial<Record<View, ViewEntry>> = {
  all: {
    symbol: "all",
    label: "library.modes.all",
    home: "/gallery",
    items: ["library", "map", "albums", "stats", "review"],
    owns: [],
    searchExample: "gallery.toolbar.searchPlaceholderGeneral",
  },
  wildlife: {
    symbol: "wildlife",
    label: "library.modes.wildlife",
    home: "/",
    items: ["collection", "gallery", "map", "albums", "stats", "review", "inaturalist"],
    owns: ["/species", "/region", "/inaturalist", "/explore", "/year-in-review"],
    searchExample: "gallery.toolbar.searchPlaceholder",
  },
  vehicles: {
    symbol: "vehicles",
    label: "library.modes.vehicles",
    home: "/vehicles",
    items: ["vehicles", "library", "map", "albums", "stats"],
    owns: ["/vehicles"],
    searchExample: "gallery.toolbar.searchPlaceholderVehicles",
  },
  general: {
    symbol: "general",
    label: "library.modes.general",
    home: "/gallery",
    items: ["library", "map", "albums", "stats"],
    owns: [],
    searchExample: "gallery.toolbar.searchPlaceholderGeneral",
  },
  sports: {
    symbol: "sports",
    label: "library.modes.sports",
    home: "/sports",
    items: ["events", "teams", "library", "map", "albums", "stats", "review"],
    owns: ["/sports"],
    searchExample: "gallery.toolbar.searchPlaceholderSports",
  },
};

// The switcher's order, fixed so a mode's place (and shortcut) never shifts when another goes off.
export const VIEW_ORDER: readonly View[] = ["all", "wildlife", "vehicles", "sports", "general"];

/** The mode whose page `pathname` is, if it belongs to one. */
export function ownerOf(pathname: string): Mode | undefined {
  for (const [view, entry] of Object.entries(VIEWS)) {
    if (entry.owns.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return view as Mode;
  }
  return undefined;
}
