// Pick photos first: a folder's photos as a grid to choose from before any matching runs. What
// is listed and ticked lives here for the whole session, so leaving the Import page and coming back
// finds the grid as it was. Nothing in it is uploaded, imported or set aside until matched.
import { isRawFile } from "./rawExtensions";

/** One photo to pick: a file in a folder on this computer (desktop), or a picked or dropped one. */
export interface PickFile {
  name: string;
  /** On this computer, read by the local API; null for a file the browser holds. */
  path: string | null;
  file: File | null;
  mtimeMs: number;
  fingerprint: string | null;
}

/** A tile: one photo, or a RAW and its JPEG from the same shot, shown and picked as one. */
export interface PickItem {
  key: string;
  /** The file the tile shows (the JPEG of a pair). */
  shown: PickFile;
  /** The RAW of a pair. */
  raw: PickFile | null;
}

interface PickState {
  items: PickItem[];
  selected: Set<string>;
}

const sessions = new Map<string, PickState>();

export function pickSession(scope: string): PickState {
  return sessions.get(scope) ?? { items: [], selected: new Set() };
}

export function savePickSession(scope: string, state: PickState): void {
  if (state.items.length === 0) sessions.delete(scope);
  else sessions.set(scope, state);
}

const folderOf = (f: PickFile) =>
  f.path ? f.path.slice(0, Math.max(f.path.lastIndexOf("/"), f.path.lastIndexOf("\\"))) : "";
const stem = (name: string) => name.replace(/\.[^.]+$/, "").toLowerCase();
const itemKey = (f: PickFile) => `${f.path ?? f.name}:${f.mtimeMs}`;

/** Tiles for `files`, in name order: a RAW and one other photo of the same name in the same
 *  folder become one tile showing the other (a browser can't show the RAW). */
export function pickItems(files: PickFile[]): PickItem[] {
  const groups = new Map<string, PickFile[]>();
  for (const f of files) {
    const k = `${folderOf(f)}\n${stem(f.name)}`;
    groups.set(k, [...(groups.get(k) ?? []), f]);
  }
  const items: PickItem[] = [];
  for (const group of groups.values()) {
    const raws = group.filter((f) => isRawFile(f.name));
    const others = group.filter((f) => !isRawFile(f.name));
    if (raws.length === 1 && others.length === 1)
      items.push({ key: itemKey(others[0]), shown: others[0], raw: raws[0] });
    else items.push(...group.map((f) => ({ key: itemKey(f), shown: f, raw: null })));
  }
  return items.sort((a, b) => a.shown.name.localeCompare(b.shown.name, undefined, { numeric: true }));
}

/** Every file a set of tiles stands for. */
export function pickedFiles(items: PickItem[]): PickFile[] {
  return items.flatMap((i) => (i.raw ? [i.shown, i.raw] : [i.shown]));
}
