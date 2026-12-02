// What a native photo grid is sent (modules/photo-grid/README.md): the photos once, as parallel arrays, and each
// column count's rows as built by layout.ts, so the row math lives here once for every platform.
import { MONTH_KEYS } from "../labels";
import { monthOf, type Grid, type Shaped } from "./layout";

/** Day and month in words for a tile's spoken label, "12 May 2026". */
export function dateLabel(t: (k: string) => string, takenAt: string | null): string | null {
  const m = takenAt && /^(\d{4})-(\d{2})-(\d{2})/.exec(takenAt);
  return m ? `${Number(m[3])} ${t(MONTH_KEYS[Number(m[2]) - 1])} ${m[1]}` : null;
}

/** A month heading's text, "May 2026". */
export const monthTitle = (t: (k: string) => string, monthKey: string): string =>
  monthKey === "undated"
    ? t("photos.undated")
    : `${t(MONTH_KEYS[Number(monthKey.slice(5, 7)) - 1])} ${monthKey.slice(0, 4)}`;

/** A tile's spoken label: the photo's name and date. */
export const tileLabel = (t: (k: string) => string, p: Shaped | undefined): string =>
  [p?.name, dateLabel(t, p?.takenAt ?? null)].filter(Boolean).join(", ") || t("photos.tile");

export interface GridItems {
  ids: string[];
  labels: string[];
  video: boolean[];
  /** Each month's heading and place ("" for none); a heading row's `month` indexes these. */
  titles: string[];
  places: string[];
  thumbDir: string;
}

/** The photos, and the months in the order they appear with each one's index. */
export function gridItems(
  photos: Shaped[],
  t: (k: string) => string,
  places: Record<string, string> | undefined,
  thumbDir: string,
): { items: GridItems; monthIndex: Map<string, number> } {
  const monthIndex = new Map<string, number>();
  const titles: string[] = [];
  const placeList: string[] = [];
  for (const p of photos) {
    const m = monthOf(p.takenAt);
    if (monthIndex.has(m)) continue;
    monthIndex.set(m, titles.length);
    titles.push(monthTitle(t, m));
    placeList.push(places?.[m] ?? "");
  }
  return {
    items: {
      ids: photos.map((p) => p.photoId),
      labels: photos.map((p) => tileLabel(t, p)),
      video: photos.map((p) => p.kind === "video"),
      titles,
      places: placeList,
      thumbDir,
    },
    monthIndex,
  };
}

/** Whether two sets of photos would draw the same grid: a reload that changed nothing is not sent again. */
export function sameItems(a: GridItems, b: GridItems): boolean {
  const same = <T>(x: T[], y: T[]) => x.length === y.length && x.every((v, i) => v === y[i]);
  return (
    a.thumbDir === b.thumbDir &&
    same(a.ids, b.ids) &&
    same(a.labels, b.labels) &&
    same(a.video, b.video) &&
    same(a.titles, b.titles) &&
    same(a.places, b.places)
  );
}

export interface GridLayoutData {
  /** Column count, or 0 for the aspect-ratio grid. */
  key: number;
  width: number;
  /** The square side when every tile is a square; 0 when `widths` lists each photo's width. */
  cell: number;
  /** Per row: 0 photos, 1 a month heading. */
  kind: number[];
  height: number[];
  /** Index of the row's first photo (a heading: the next photo's). */
  first: number[];
  count: number[];
  /** A heading row's month index, else -1. */
  month: number[];
  widths: number[];
}

/** One grid's rows as flat arrays: a few numbers a row, and a width per photo only when widths vary. */
export function gridLayout(grid: Grid, key: number, width: number, monthIndex: Map<string, number>): GridLayoutData {
  const n = grid.rows.length;
  const kind = new Array<number>(n);
  const first = new Array<number>(n);
  const count = new Array<number>(n);
  const month = new Array<number>(n);
  let cell = -1;
  for (let r = 0; r < n; r++) {
    const row = grid.rows[r];
    first[r] = grid.firstIndex[r] ?? 0;
    if (row.type === "heading") {
      kind[r] = 1;
      count[r] = 0;
      month[r] = monthIndex.get(row.monthKey) ?? -1;
      continue;
    }
    kind[r] = 0;
    count[r] = row.ids.length;
    month[r] = -1;
    for (const w of row.widths) {
      if (cell === -1) cell = w;
      else if (cell !== w) cell = 0;
    }
    if (cell !== 0 && grid.heights[r] !== cell) cell = 0;
  }
  const square = cell > 0;
  return {
    key,
    width,
    cell: square ? cell : 0,
    kind,
    height: grid.heights,
    first,
    count,
    month,
    widths: square ? [] : grid.rows.flatMap((r) => (r.type === "photos" ? r.widths : [])),
  };
}
