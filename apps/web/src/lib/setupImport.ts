import { api } from "../api/client";

// Set while setup's folders are importing, so only then does every page poll for them.
const KEY = "lifer:setupImport";
export const SETUP_IMPORT_STARTED = "lifer:setup-import-started";

export function followingSetupImport(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function followSetupImport(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    // Without storage the tray only shows on the page that started it.
  }
}

/** Imports setup's kept folders where they are, once the species lists finish: in the background
 *  on the server, so leaving setup never stops it. */
export async function startSetupImport(folders: string[]): Promise<void> {
  await api.post("/library/import-in-place", { folders });
  showSetupImport();
}

/** Shows the tray for folders just queued to import in place (setup's, or a Lightroom catalogue's). */
export function showSetupImport(): void {
  followSetupImport(true);
  window.dispatchEvent(new Event(SETUP_IMPORT_STARTED));
}
