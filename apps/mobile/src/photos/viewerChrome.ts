import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

// Read at start-up, so a screen's first frame (the viewer's open flight) already knows the setting.
let last = false;
void AccessibilityInfo.isReduceMotionEnabled?.()
  .then((v) => (last = v))
  .catch(() => undefined);

/** The last known Reduce Motion setting, with no waiting. */
export const reduceMotionNow = (): boolean => last;

/** The system Reduce Motion setting, kept current while mounted. */
export function useReduceMotion(): boolean {
  const [on, setOn] = useState(last);
  useEffect(() => {
    let alive = true;
    const keep = (v: boolean) => {
      last = v;
      if (alive) setOn(v);
    };
    void AccessibilityInfo.isReduceMotionEnabled().then(keep);
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", keep);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return on;
}

/** How many neighbours the filmstrip shows each side: up to `max`, fewer when the window is too narrow for 44 pt targets. */
export function filmstripSide(windowWidth: number, thumb: number, gap: number, max: number): number {
  const fit = Math.floor((windowWidth - 32 + gap) / (thumb + gap));
  return Math.max(0, Math.min(max, Math.floor((fit - 1) / 2)));
}
