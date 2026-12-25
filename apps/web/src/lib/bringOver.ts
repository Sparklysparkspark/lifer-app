// Typed calls for the desktop shell's bring-over job (apps/desktop/src-tauri/src/bring_over.rs).
// Beaver brings Lifer's library over; Move back runs the same job the other way.
import { appBuild } from "./appBuild";
import { tauriInvoke } from "./tauri";

export type BringOverBlocked = "updating" | "moving" | "newer" | "older-database" | "no-room";

export interface BringOverFound {
  libraryFolder: string | null;
  bytes: number;
  // The disk makes instant copies (copy-on-write).
  clone: boolean;
  freeBytes: number | null;
  remote: boolean;
  blocked: BringOverBlocked | null;
}

export type BringOverPhase = "idle" | "copying" | "checking" | "ready" | "switching" | "merging" | "done" | "failed";

export interface BringOverStatus {
  phase: BringOverPhase;
  fraction: number;
  bytesDone: number;
  bytesTotal: number;
  error: string | null;
  // Once done; a merge adds its own counts, which GET /library/merge keeps current.
  // libraryInOtherAppData: the library still sits inside Lifer's app data folder.
  summary: { broughtOverAt?: number; added?: number; libraryInOtherAppData?: boolean } | null;
}

export interface LibraryBackup {
  id: string;
  label: string;
  bytes: number;
  // Seconds since 1970.
  createdAt: number;
}

function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const invoke = tauriInvoke();
  if (!invoke) return Promise.reject(new Error("Only in the desktop app"));
  return invoke(cmd, args) as Promise<T>;
}

/** Beaver on the desktop: the only place a Lifer library can be brought over. */
export function bringOverAvailable(): boolean {
  return appBuild() === "beaver" && tauriInvoke() !== null;
}

export const RUNNING_PHASES: readonly BringOverPhase[] = ["copying", "checking", "switching", "merging"];

export const bringOver = {
  find: () => call<BringOverFound | null>("bring_over_find"),
  start: () => call<void>("bring_over_start"),
  status: () => call<BringOverStatus>("bring_over_status"),
  cancel: () => call<void>("bring_over_cancel"),
  open: () => call<void>("bring_over_open"),
  // Blocked until the other app finishes an update or move: opens it, and this app quits.
  openOther: () => call<void>("bring_over_open_other"),
  moveBack: () => call<void>("handover_move_back"),
  backups: () => call<LibraryBackup[]>("library_backups"),
  removeBackup: (id: string) => call<void>("library_backup_remove", { id }),
};
