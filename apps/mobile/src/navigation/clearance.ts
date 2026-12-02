import { createContext, useContext } from "react";
import { Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** How much of the bottom of a tab screen the tab bar (and the trip bar above it) covers, for pieces we pin ourselves. */
export const TabClearanceContext = createContext(0);
export const useTabClearance = (): number => useContext(TabClearanceContext);

/** What a list's automatic inset already clears: the floating iOS 26 tab bar and the gap under it. Android has no automatic inset. */
export const TAB_BAR = Platform.OS === "ios" ? 92 : 0;
/** Android's Material navigation bar, which also overlays the tab content. */
const ANDROID_TAB_BAR = 80;
/** The trip bar above the tab bar. */
export const TRIP_BAR = 62;

/** What the trip bar adds under a list whose automatic inset already clears the tab bar; 0 off the tabs. */
export const useTripBarInset = (): number => Math.max(0, useTabClearance() - TAB_BAR);

/** How much of a tab screen the tab bar covers; on Android that includes the gesture inset under it. */
export function useTabBarCover(): number {
  const bottom = useSafeAreaInsets().bottom;
  return Platform.OS === "ios" ? TAB_BAR : ANDROID_TAB_BAR + bottom;
}
