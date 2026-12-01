// "N photos so far": kept outside the app context so a tick re-renders only the line that shows it,
// not every screen.
import { useSyncExternalStore } from "react";
import { throttle } from "./yield";

let value: number | null = null;
const listeners = new Set<() => void>();
const emit = (n: number | null) => {
  value = n;
  listeners.forEach((l) => l());
};
const ticks = throttle(emit, 500);

export const setSyncProgress = (n: number | null): void => (n === null ? emit(null) : ticks(n));
export const useSyncProgress = (): number | null =>
  useSyncExternalStore(
    (fn) => (listeners.add(fn), () => void listeners.delete(fn)),
    () => value,
  );

// The checklist being fetched ("Getting Canada's list"), or null.
let region: string | null = null;
const regionListeners = new Set<() => void>();
export const setSyncRegion = (name: string | null): void => {
  region = name;
  regionListeners.forEach((l) => l());
};
export const useSyncRegion = (): string | null =>
  useSyncExternalStore(
    (fn) => (regionListeners.add(fn), () => void regionListeners.delete(fn)),
    () => region,
  );
