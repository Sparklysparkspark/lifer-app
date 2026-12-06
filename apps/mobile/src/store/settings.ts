import type { Db } from "./db";
import { getMeta, setMeta } from "./meta";

import type { AppearancePref } from "../theme/useTheme";

export type { AppearancePref };
export type Mode = "standalone" | "paired";
/** Screen: the hub's 2048 px copy; large: 4096 px; full: the original as "View full size" gets it. */
export type ShowcaseSize = "screen" | "large" | "full";
/** Featured photos; those plus each species' best; or every photo in the library. */
export type ShowcaseScope = "featured" | "best" | "all";

export interface Settings {
  appearance: AppearancePref;
  /** MR14: downloads of photos wait for Wi-Fi. Lifer data (marks, lists) is tiny and always syncs. */
  wifiOnly: boolean;
  /** Thumbnail cache cap in bytes (default 1 GB). */
  thumbCapBytes: number;
  /** Which photos the showcase keeps. */
  showcaseScope: ShowcaseScope;
  /** The size the showcase keeps them at. */
  showcaseSize: ShowcaseSize;
  /** Which name leads on cards and rows. */
  nameOrder: "common" | "scientific";
  /** Smart search offline: the hub's text encoder and photo vectors kept on the phone. On until the person removes it. */
  smartSearch: boolean;
  /** Offline identification: on by default where the phone can run it, so pairing is the only setup. */
  offlineId: boolean;
  /** The person turned offline identification on or off themselves; until then it follows the default. */
  offlineIdChosen: boolean;
  /** Its model downloads only on Wi-Fi. */
  offlineIdWifiOnly: boolean;
  /** The trip whose bar above the tab bar the person hid (it returns with the next trip). */
  hiddenTripBar: string | null;
  /** The Albums tab's last segment. */
  albumsSegment: "albums" | "trips";
  /** The species page's About folded away, on every species until opened again. */
  aboutCollapsed: boolean;
}

export const GB = 1024 ** 3;
/** The person's choice of how much the phone keeps; NO_CAP keeps everything until they clear it. */
export const NO_CAP = Number.MAX_SAFE_INTEGER;
export const THUMB_CAPS = [
  250 * 1024 ** 2,
  500 * 1024 ** 2,
  GB,
  2 * GB,
  4 * GB,
  8 * GB,
  16 * GB,
  32 * GB,
  NO_CAP,
] as const;

export const DEFAULT_SETTINGS: Settings = {
  appearance: "system",
  wifiOnly: true,
  thumbCapBytes: GB,
  showcaseScope: "best",
  showcaseSize: "screen",
  nameOrder: "common",
  smartSearch: true,
  offlineId: true,
  offlineIdChosen: false,
  offlineIdWifiOnly: true,
  hiddenTripBar: null,
  albumsSegment: "albums",
  aboutCollapsed: false,
};

export async function loadSettings(db: Db): Promise<Settings> {
  const { showcaseFeaturedOnly, ...saved } =
    (await getMeta<Partial<Settings> & { showcaseFeaturedOnly?: boolean }>(db, "settings")) ?? {};
  // The old Featured only switch.
  if (showcaseFeaturedOnly && !saved.showcaseScope) saved.showcaseScope = "featured";
  // Saved before it was on by default, an untouched false was only the old default.
  if (!saved.offlineIdChosen) delete saved.offlineId;
  return { ...DEFAULT_SETTINGS, ...saved };
}

export const saveSettings = (db: Db, s: Settings): Promise<void> => setMeta(db, "settings", s);

export const loadMode = (db: Db): Promise<Mode | null> => getMeta<Mode>(db, "mode");
export const saveMode = (db: Db, mode: Mode): Promise<void> => setMeta(db, "mode", mode);
