import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactElement } from "react";
import { Animated, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import { GestureDetector, usePinchGesture } from "react-native-gesture-handler";
import { Image } from "expo-image";
import { useApp } from "../app/AppContext";
import { useTranslation } from "react-i18next";
import { MONTH_KEYS } from "../labels";
import { ON_BACKDROP, ON_BACKDROP_MUTED, PHOTO_WASH, spacing, type } from "../theme/theme";
import { useTheme } from "../theme/useTheme";
import { CachedTile } from "./CachedTile";
import { CroppedImage } from "../ui/CroppedImage";
import { haptics } from "../ui/haptics";
import { buildGrid, monthAt, photoAt, rowOfPhoto, type Grid, type Shaped } from "./layout";
import {
  BAND,
  DENSE_FROM,
  FADE,
  FIT_UPTO,
  SEAMLESS_FROM,
  bandScale,
  fadeAt,
  handoff,
  onScreen,
  pinchTarget,
  refocus,
  stepColumns,
  warmRange,
  type Columns,
  type Pt,
} from "./pinch";
import { pinchLayer, type PinchLayer } from "./pinchLayer";
import { Scrubber, type ScrubberHandle } from "./Scrubber";
import { scrollChrome } from "./scrollChrome";
import { useReduceMotion } from "./viewerChrome";
import { tileFrame, type Rect } from "./zoomFrame";
import { registerZoomOrigin, zoomOpening, type ZoomOrigin } from "./zoomOrigin";
import { usePullRefresh } from "../ui/usePullRefresh";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TAB_BAR, useTabClearance } from "../navigation/clearance";
import { sizeClassOf } from "../ui/sizeClass";

/** Day and month in words for a tile's spoken label, "12 May 2026". */
function dateLabel(t: (k: string) => string, takenAt: string | null): string | null {
  const m = takenAt && /^(\d{4})-(\d{2})-(\d{2})/.exec(takenAt);
  return m ? `${Number(m[3])} ${t(MONTH_KEYS[Number(m[2]) - 1])} ${m[1]}` : null;
}

interface Props {
  photos: Shaped[];
  /** Month headings (with the place) and a scrubber: the whole library. */
  byMonth?: boolean;
  /** With `byMonth`: one seamless grid, no headings, the scrubber still names the month. From SEAMLESS_FROM
   *  columns the grid is seamless anyway. */
  continuous?: boolean;
  /** Squares this many across (see COLUMN_STEPS), or photos kept in their shape. */
  columns?: number;
  aspect?: boolean;
  places?: Record<string, string>;
  onOpen: (index: number) => void;
  /** Pinch out for bigger tiles (fewer columns), pinch in for smaller: called with the column count the pinch asks for. */
  onPinch?: (columns: Columns) => void;
  header?: ReactElement;
  /** Below the last row (clearance for a floating toolbar). */
  footer?: ReactElement;
  /** The first block runs under a transparent navigation bar (a photo hero), so no automatic inset. */
  underBar?: boolean;
  empty?: ReactElement;
  onRefresh?: () => void;
  refreshing?: boolean;
  /** Content starts this far down, under a title laid over the grid; photos still scroll up behind it. */
  topInset?: number;
  /** Where month headings stick, below that title while it shows. */
  stickyTop?: number;
  /**
   * The title over the grid hides on a scroll down and returns on a scroll up; `atTop` says nothing has
   * scrolled under it yet. Called only when either flips.
   */
  onChrome?: (shown: boolean, atTop: boolean) => void;
  /** The first and last photo in view. */
  onVisible?: (first: Shaped, last: Shaped) => void;
}

/** The pinch's settle: about 0.35 s, no visible bounce. */
const SETTLE = { stiffness: 320, damping: 36, mass: 1, useNativeDriver: true } as const;

/** Tiles in each next-grid layer: a dense grid's layer covers the rows around the fingers, not the whole screen. */
const LAYER_CAP = 160;

/** The next grid fading in over the old one while pinching, toward fewer columns (`out`) or more (`in`). */
interface Layer {
  dir: "out" | "in";
  columns: Columns;
  layer: PinchLayer;
  /** Holds the layer up from the moment the fingers lift until the list underneath has drawn the new grid. */
  hold: Animated.Value;
  opacity: Animated.AnimatedNode;
  dense: boolean;
}

const centre = (r: Rect): Pt => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
/** A native value's current number, stopping whatever animation moves it. */
const stopAt = (v: Animated.Value) => new Promise<number>((done) => v.stopAnimation(done));

/** A virtualized grid with fixed row heights, so 60,000 photos scroll without measuring. */
// White with a soft shadow so it reads over any photo, on top of the Gallery title's gradient.
const stuckText = {
  color: ON_BACKDROP,
  textShadowColor: PHOTO_WASH,
  textShadowOffset: { width: 0, height: 1 },
  textShadowRadius: 3,
} as const;

export function PhotoGrid({
  photos,
  byMonth,
  continuous,
  columns = 3,
  aspect,
  places,
  onOpen,
  onPinch,
  header,
  footer,
  underBar,
  empty,
  onRefresh,
  refreshing,
  topInset,
  stickyTop,
  onChrome,
  onVisible,
}: Props) {
  const { width, fontScale: scale } = useWindowDimensions();
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { media } = useApp();
  // Room under the last row: a grid laid out by hand (no automatic inset) clears the home indicator, tab bar and
  // trip bar itself; one with the automatic inset only needs the trip bar, which that inset leaves out.
  const clearance = useTabClearance();
  const safeBottom = Math.max(useSafeAreaInsets().bottom, clearance);
  const manualInset = !!underBar || topInset !== undefined;
  const bottomRoom = manualInset ? safeBottom : Math.max(0, clearance - TAB_BAR);
  const pull = usePullRefresh(onRefresh, refreshing ?? false);
  // The heading grows with Dynamic Type and wraps to two lines; its row height is fixed so the list can skip measuring.
  const lines = scale > 1.3 ? 3 : 1;
  const headingHeight = Math.round(18 + 26 * Math.min(scale, 3.2) * lines);
  // Every column count's grid is kept once built, so a pinch's next grid is ready and the step reuses it.
  const gridFor = useMemo(() => {
    const built = new Map<number, Grid>();
    return (n: number): Grid => {
      let g = built.get(n);
      if (!g) {
        const withHeadings = !!byMonth && !continuous && n < SEAMLESS_FROM;
        g = buildGrid(photos, { width, headingHeight, withHeadings }, { columns: n, fit: n <= FIT_UPTO });
        built.set(n, g);
      }
      return g;
    };
  }, [photos, width, headingHeight, byMonth, continuous]);
  const grid = useMemo<Grid>(
    () =>
      aspect
        ? buildGrid(
            photos,
            { width, headingHeight, withHeadings: !!byMonth && !continuous },
            { aspect: sizeClassOf(width) === "compact" ? 130 : 200 },
          )
        : gridFor(columns),
    [gridFor, photos, width, headingHeight, byMonth, continuous, aspect, columns],
  );
  const dense = !aspect && columns >= DENSE_FROM;
  const list = useRef<FlashListRef<Grid["rows"][number]>>(null);
  const scrubber = useRef<ScrubberHandle>(null);
  const total = grid.offsets.length ? grid.offsets[grid.offsets.length - 1] + grid.heights[grid.heights.length - 1] : 0;
  const viewport = useRef(1);
  const offsetY = useRef(0);

  const monthLabel = (monthKey: string) =>
    monthKey === "undated"
      ? t("photos.undated")
      : `${t(MONTH_KEYS[Number(monthKey.slice(5, 7)) - 1])} ${monthKey.slice(0, 4)}`;
  const scrubTo = (f: number) =>
    list.current?.scrollToOffset({ offset: f * Math.max(0, total - viewport.current), animated: false });

  const headerHeight = useRef(0);
  /** The header's own height, without the spacer under a title laid over the grid. */
  const headerBody = useRef(0);
  const footerHeight = useRef(0);
  /** The scroll view's automatic insets, which let the offset run below 0 and past the content. */
  const insets = useRef({ top: 0, bottom: 0 });
  const reduceMotion = useReduceMotion();
  // The bars laid over the bottom of a grid that sets its own insets: a row behind them is out of view.
  const bottomCover = manualInset ? safeBottom : 0;
  // Headings stick below a title laid over the grid. FlashList adds the offset as space above the first row
  // too, so it is taken out of topInset's spacer below; a grid with no headings has nothing to stick.
  const stick = stickyTop !== undefined && grid.headings.length > 0 ? stickyTop : undefined;
  const spacer = topInset ? Math.max(0, topInset - (stick ?? 0)) : 0;
  const latest = useRef({
    grid,
    gridFor,
    columns,
    width,
    photos,
    onVisible,
    topInset,
    reduceMotion,
    bottomCover,
    stick,
    spacer,
  });
  latest.current = {
    grid,
    gridFor,
    columns,
    width,
    photos,
    onVisible,
    topInset,
    reduceMotion,
    bottomCover,
    stick,
    spacer,
  };
  // The header's height for this render's title spacer, before the header has laid out again.
  const headerNow = () => headerBody.current + latest.current.spacer + (latest.current.stick ?? 0);

  // The viewer grows out of a tile and flies back into it (zoomOrigin.ts): frames are the layout's own math
  // plus where the list sits in the window, so nothing is measured per tile.
  const box = useRef<ComponentRef<typeof View>>(null);
  const place = useRef({ x: 0, y: 0 });
  const measure = () => box.current?.measureInWindow((x, y) => (place.current = { x, y }));
  const [hidden, setHidden] = useState<string | null>(null);
  const [focusAsk, setFocusAsk] = useState({ id: "", n: 0 });
  const zoom = useMemo<ZoomOrigin>(() => {
    const indexOf = (id: string) => latest.current.photos.findIndex((p) => p.photoId === id);
    return {
      frameOf(id) {
        const { grid: g, photos: ps } = latest.current;
        const i = indexOf(id);
        const tile =
          i < 0
            ? null
            : tileFrame(g, i, {
                ...place.current,
                height: viewport.current,
                scrollY: offsetY.current,
                headerHeight: headerHeight.current,
              });
        if (!tile) return null;
        const p = ps[i];
        return { ...tile, aspect: p.width && p.height ? p.width / p.height : tile.width / tile.height };
      },
      reveal(id) {
        const { grid: g, topInset: inset = 0, bottomCover: below } = latest.current;
        const i = indexOf(id);
        const row = i < 0 ? -1 : rowOfPhoto(g, i);
        if (row < 0) return;
        const top = headerHeight.current + g.offsets[row];
        const bottom = top + g.heights[row];
        // A row under the title laid over the grid counts as out of view.
        const to =
          top < offsetY.current + inset
            ? top - inset
            : bottom > offsetY.current + viewport.current - below
              ? bottom - viewport.current + below
              : null;
        if (to === null) return;
        // Set now, not on the scroll event, so a frameOf straight after sees the new offset.
        offsetY.current = Math.max(0, to);
        list.current?.scrollToOffset({ offset: offsetY.current, animated: false });
      },
      hide: setHidden,
      focus: (id) => setFocusAsk((f) => ({ id, n: f.n + 1 })),
    };
  }, []);
  useEffect(() => registerZoomOrigin(zoom), [zoom]);
  const openAt = (index: number) => {
    if (pinchingNow.current) return;
    measure();
    const id = photos[index]?.photoId;
    if (id) zoomOpening(zoom, id);
    onOpen(index);
  };
  const chrome = useRef({ step: scrollChrome(), shown: true, atTop: true }).current;

  // The photos in view, and their neighbours a pinch to the next denser grid would bring in: their thumbnails
  // are decoded into memory ahead (CroppedImage keeps them there), so that grid draws complete on its first frame.
  const seen = useRef({ first: 0, last: -1, timer: undefined as ReturnType<typeof setTimeout> | undefined });
  const warm = () => {
    clearTimeout(seen.current.timer);
    const { photos: ps, columns: c } = latest.current;
    if (!onPinch || seen.current.last < 0 || !ps.length) return;
    const [a, b] = warmRange(seen.current.first, Math.min(seen.current.last, ps.length - 1), c, ps.length);
    const uris: string[] = [];
    for (let i = a; i <= b; i++) {
      const uri = media.thumbSaved(ps[i].photoId);
      if (uri) uris.push(uri);
    }
    if (uris.length) void Image.prefetch(uris, "memory-disk").catch(() => undefined);
    // The grids a pinch either way would show, built while nothing moves.
    if (!latest.current.reduceMotion) for (const d of [1, -1]) latest.current.gridFor(stepColumns(c, d));
  };
  const warmRef = useRef(warm);
  warmRef.current = warm;
  useEffect(() => () => clearTimeout(seen.current.timer), []);
  // Stable for the list's lifetime: a viewability callback cannot change on the fly.
  const viewable = useRef(({ viewableItems }: { viewableItems: { index: number | null }[] }) => {
    const { grid: g, photos: ps, onVisible: report } = latest.current;
    const rows = viewableItems.flatMap((v) =>
      v.index !== null && g.rows[v.index]?.type === "photos" ? [v.index] : [],
    );
    if (!rows.length) return;
    const lo = Math.min(...rows);
    const hi = Math.max(...rows);
    const last = g.rows[hi];
    const from = g.firstIndex[lo];
    const to = g.firstIndex[hi] + (last.type === "photos" ? last.ids.length - 1 : 0);
    seen.current.first = from;
    seen.current.last = to;
    clearTimeout(seen.current.timer);
    seen.current.timer = setTimeout(() => warmRef.current(), 300);
    const a = ps[from];
    const b = ps[to];
    if (report && a && b) report(a, b);
  }).current;

  // Pinch: during the gesture the old grid only scales, on the UI thread (the scale arrives through a native
  // Animated.event), about where the fingers met, while the next grid's tiles around them fade in over it, as in
  // Photos: a layer laid out by the next grid's own math, mounted once as the fingers land, placed so the photo
  // under them sits on itself. Letting go commits at most one column step: the list takes the new columns under
  // the held layer, drawn at the same size and place, both spring to rest together and the layer fades once the
  // list has drawn. Reduce Motion: no scaling and no layer, the step lands at once.
  const fingers = useRef(new Animated.Value(1)).current;
  const settle = useRef(new Animated.Value(1)).current;
  const focusX = useRef(new Animated.Value(0)).current;
  const focusY = useRef(new Animated.Value(0)).current;
  const shiftX = useRef(new Animated.Value(0)).current;
  const shiftY = useRef(new Animated.Value(0)).current;
  /** 1 while the layers follow the fingers, 0 once one is held for the step. */
  const free = useRef(new Animated.Value(1)).current;
  // Carries the layer from the old grid's frame to the new one's at the step, so it stays on the list.
  const innerX = useRef(new Animated.Value(0)).current;
  const innerY = useRef(new Animated.Value(0)).current;
  const innerScale = useRef(new Animated.Value(1)).current;
  const focal = useRef<Pt>({ x: 0, y: 0 });
  /** What the transform is at rest or was stopped at, in JS: the scale's centre, settle and shift. */
  const settleAt = useRef(1);
  const shiftAt = useRef<Pt>({ x: 0, y: 0 });
  const stopped = useRef<Promise<void>>(Promise.resolve());
  /** The photo under the fingers and its tile in the list's own frame, found as they land. */
  const anchor = useRef<{ index: number; rect: Rect } | null>(null);
  const [layers, setLayers] = useState<Layer[]>([]);
  const hasLanded = useRef(false);
  const layersNow = useRef(layers);
  layersNow.current = layers;
  /** A step on its way to the parent: applied as the new grid is laid out. */
  const commit = useRef<{
    columns: number;
    index: number;
    rect: Rect;
    at: Pt;
    scale: number;
    shift: Pt;
    layer: Layer | null;
  } | null>(null);
  // Taps are ignored while pinching (a lifted finger is not a tap).
  const pinchingNow = useRef(false);
  const onScale = useRef(
    Animated.event([{ nativeEvent: { handlerData: { scale: fingers } } }], { useNativeDriver: true }),
  ).current;
  const spring = (v: Animated.Value, toValue: number) => Animated.spring(v, { toValue, ...SETTLE });
  const rest = () => {
    commit.current = null;
    settleAt.current = 1;
    shiftAt.current = { x: 0, y: 0 };
    const fade = layersNow.current.map((l) =>
      Animated.timing(l.hold, { toValue: 0, duration: 200, useNativeDriver: true }),
    );
    Animated.parallel([spring(fingers, 1), spring(settle, 1), spring(shiftX, 0), spring(shiftY, 0), ...fade]).start(
      ({ finished }) => finished && setLayers([]),
    );
  };

  /** The photo at a point of the view, else the nearest below a heading, else the last one. */
  const photoUnder = (p: Pt): number => {
    const { grid: g, photos: ps } = latest.current;
    const y = offsetY.current + p.y - headerHeight.current;
    const hit = photoAt(g, p.x, y);
    if (hit >= 0) return hit;
    const below = photoAt(g, p.x, y + headingHeight);
    return below >= 0 ? below : y > 0 ? ps.length - 1 : 0;
  };

  /** Finds the photo under the fingers and, motion allowed, mounts the next grids' layers around it. */
  const landed = (p: Pt) => {
    const { grid: g, gridFor: next, columns: c, width: w, photos: ps, reduceMotion: still } = latest.current;
    const index = ps.length ? photoUnder(p) : -1;
    const rect =
      index < 0
        ? null
        : tileFrame(g, index, {
            x: 0,
            y: 0,
            height: viewport.current,
            scrollY: offsetY.current,
            headerHeight: headerHeight.current,
          });
    anchor.current = rect ? { index, rect } : null;
    for (const l of layersNow.current) l.hold.setValue(0);
    if (still || !rect) return setLayers([]);
    free.setValue(1);
    innerX.setValue(0);
    innerY.setValue(0);
    innerScale.setValue(1);
    const built: Layer[] = [];
    for (const dir of ["out", "in"] as const) {
      const n = stepColumns(c, dir === "out" ? 1 : -1);
      if (n === c) continue;
      const view = { width: w, height: viewport.current };
      // Pinching in shrinks the layer, so it reaches further to cover the view when it is fully in.
      const layer = pinchLayer(next(n), index, rect, view, dir === "in" ? 1 / FADE.in.inputRange[0] : 1, LAYER_CAP);
      if (!layer) continue;
      const hold = new Animated.Value(0);
      const ramp = fingers.interpolate({
        inputRange: [...FADE[dir].inputRange],
        outputRange: [...FADE[dir].outputRange],
        extrapolate: "clamp",
      });
      built.push({
        dir,
        columns: n,
        layer,
        hold,
        opacity: Animated.add(Animated.multiply(ramp, free), hold),
        dense: n >= DENSE_FROM,
      });
    }
    setLayers(built);
  };

  const pinch = usePinchGesture({
    enabled: !!onPinch,
    useAnimated: true,
    onUpdate: onScale,
    onBegin: (e) => {
      pinchingNow.current = true;
      warm();
      // A pinch during the settle carries on from what is on screen.
      fingers.stopAnimation();
      stopped.current = Promise.all([stopAt(settle), stopAt(shiftX), stopAt(shiftY)]).then(([s, x, y]) => {
        settleAt.current = s;
        shiftAt.current = { x, y };
      });
      // Where the fingers land, when the platform says, so the layers mount before the scale moves; else on activation.
      const at = e as unknown as Partial<Pt & { focalX: number; focalY: number }> | undefined;
      hasLanded.current = Number.isFinite(at?.focalX) && Number.isFinite(at?.focalY);
      if (hasLanded.current) landed({ x: at!.focalX!, y: at!.focalY! });
    },
    onActivate: (e) => {
      const p = { x: e.focalX, y: e.focalY };
      if (!hasLanded.current) landed(p);
      hasLanded.current = true;
      void stopped.current.then(() => {
        const t = refocus(shiftAt.current, settleAt.current, focal.current, p);
        shiftAt.current = t;
        shiftX.setValue(t.x);
        shiftY.setValue(t.y);
        focal.current = p;
        focusX.setValue(p.x - latest.current.width / 2);
        focusY.setValue(p.y - viewport.current / 2);
      });
    },
    onDeactivate: (e) => {
      const { columns: c, reduceMotion: still } = latest.current;
      const next = pinchTarget(c, e.scale);
      if (e.canceled || next === c) return rest();
      const scale = still ? 1 : bandScale(e.scale) * settleAt.current;
      const layer = layersNow.current.find((l) => l.columns === next) ?? null;
      if (layer) {
        // The layer stops following the fingers and is held up while the list underneath changes.
        free.setValue(0);
        layer.hold.setValue(fadeAt(layer.dir, e.scale));
        Animated.timing(layer.hold, { toValue: 1, duration: 90, useNativeDriver: true }).start();
      }
      const a = anchor.current;
      commit.current = a
        ? {
            columns: next,
            index: a.index,
            rect: a.rect,
            at: onScreen(centre(a.rect), focal.current, scale, shiftAt.current),
            scale,
            shift: shiftAt.current,
            layer,
          }
        : null;
      haptics.step();
      onPinch?.(next);
      // A parent that keeps its columns leaves no new grid to settle: rest anyway.
      setTimeout(() => {
        if (commit.current?.columns !== next) return;
        commit.current = null;
        rest();
      }, 1000);
    },
    onFinalize: () => {
      // The fingers lifting land just after the gesture ends.
      setTimeout(() => (pinchingNow.current = false), 250);
    },
  });

  // F-4: a change of columns or width that is not a pinch (the View menu, a rotation, a fold opening) keeps the
  // photo at the top of the view there, by photo, not by row number.
  const shape = `${columns}:${width}:${!!aspect}`;
  const before = useRef({ grid, shape, photos });
  // Before paint, so the new grid's first frame is already where the old one was drawn.
  useLayoutEffect(() => {
    const was = before.current;
    before.current = { grid, shape, photos };
    const m = commit.current;
    const scrollTo = (offset: number) => {
      offsetY.current = offset;
      list.current?.scrollToOffset({ offset, animated: false });
      // Again once the list has its new content size, which may have capped the first scroll.
      requestAnimationFrame(() => list.current?.scrollToOffset({ offset, animated: false }));
    };
    if (m && m.columns === columns && !aspect) {
      commit.current = null;
      const row = rowOfPhoto(grid, m.index);
      const r = grid.rows[row];
      if (row < 0 || r?.type !== "photos") return rest();
      const k = m.index - grid.firstIndex[row];
      let left = 0;
      for (let i = 0; i < k; i++) left += r.widths[i];
      const wn = r.widths[k];
      const hn = grid.heights[row];
      const header = headerNow();
      const mid = header + grid.offsets[row] + hn / 2;
      const content = header + total + footerHeight.current;
      // The photo comes to rest at the fingers' height, as far as the list can scroll.
      const offset = Math.max(
        -insets.current.top,
        Math.min(mid - focal.current.y, content + insets.current.bottom - viewport.current),
      );
      scrollTo(offset);
      if (reduceMotion) return;
      const f = Math.sqrt((m.rect.width * m.rect.height) / (wn * hn));
      const scale = m.scale * f;
      const t = handoff(m.at, focal.current, scale, { x: left + wn / 2, y: mid - offset });
      fingers.setValue(1);
      settle.setValue(scale);
      shiftX.setValue(t.x);
      shiftY.setValue(t.y);
      settleAt.current = 1;
      shiftAt.current = { x: 0, y: 0 };
      if (m.layer) {
        innerScale.setValue(1 / f);
        innerX.setValue((m.shift.x - t.x) / scale);
        innerY.setValue((m.shift.y - t.y) / scale);
      }
      Animated.parallel([spring(settle, 1), spring(shiftX, 0), spring(shiftY, 0)]).start();
      const held = m.layer;
      // The layer lies exactly on the new list, so it fades once the list has drawn under it.
      if (held)
        setTimeout(
          () =>
            Animated.timing(held.hold, { toValue: 0, duration: 200, useNativeDriver: true }).start(
              ({ finished }) => finished && layersNow.current.includes(held) && setLayers([]),
            ),
          120,
        );
      return;
    }
    // New photos (a search's results) start at the top as any new list does.
    if (was.shape === shape || was.photos !== photos) return;
    const y = offsetY.current - headerHeight.current;
    let row = 0;
    while (row + 1 < was.grid.offsets.length && was.grid.offsets[row + 1] <= y) row++;
    if (row === 0 || was.grid.rows[row]?.type !== "photos") return;
    const to = rowOfPhoto(grid, was.grid.firstIndex[row]);
    if (to >= 0) scrollTo(Math.max(0, headerNow() + grid.offsets[to]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grid, shape]);

  /** A month's heading row; stuck at the top it sits in the title's dark gradient over photos. */
  const monthHeading = (monthKey: string, stuck: boolean) => (
    <View
      accessible
      accessibilityRole="header"
      style={{
        height: headingHeight,
        justifyContent: "flex-end",
        paddingHorizontal: spacing.page,
        paddingBottom: 6,
        // Stuck at the top it sits in the title's dark gradient over photos, like Photos: no bar, white text.
        backgroundColor: stuck ? "transparent" : colors.canvas,
      }}
    >
      <Text
        numberOfLines={lines}
        style={[{ color: colors.ink, fontSize: type["title-3"].size, fontWeight: "700" }, stuck && stuckText]}
      >
        {monthLabel(monthKey)}
        {places?.[monthKey] ? (
          <Text
            style={[
              { color: colors.muted, fontSize: type.subheadline.size, fontWeight: "400" },
              stuck && { color: ON_BACKDROP_MUTED },
            ]}
          >{`  ${places[monthKey]}`}</Text>
        ) : null}
      </Text>
    </View>
  );

  const body = (
    <FlashList
      ref={list}
      data={grid.rows}
      keyExtractor={(r) => r.key}
      extraData={`${hidden}:${focusAsk.n}`}
      getItemType={(r) => r.type}
      contentInsetAdjustmentBehavior={underBar || topInset !== undefined ? "never" : "automatic"}
      keyboardDismissMode="on-drag"
      ListFooterComponent={
        <View onLayout={(e) => (footerHeight.current = e.nativeEvent.layout.height)}>
          {footer}
          <View style={{ height: bottomRoom }} />
        </View>
      }
      ListHeaderComponent={
        header || topInset ? (
          // FlashList's own spacer of the sticky offset follows this view, so the list starts at topInset either way.
          <View
            onLayout={(e) => {
              headerBody.current = e.nativeEvent.layout.height - spacer;
              headerHeight.current = e.nativeEvent.layout.height + (latest.current.stick ?? 0);
            }}
          >
            {topInset ? <View style={{ height: spacer }} /> : null}
            {header}
          </View>
        ) : undefined
      }
      ListEmptyComponent={empty}
      stickyHeaderIndices={grid.headings}
      // The list's own copy of the stuck heading hides, or it scrolls on up behind a title laid over the grid.
      stickyHeaderConfig={stick !== undefined ? { offset: stick, hideRelatedCell: true } : undefined}
      onViewableItemsChanged={viewable}
      progressViewOffset={topInset}
      drawDistance={dense ? 600 : 400}
      onRefresh={pull.onRefresh}
      refreshing={pull.refreshing}
      onLayout={(e) => (viewport.current = e.nativeEvent.layout.height)}
      onScroll={(e) => {
        offsetY.current = e.nativeEvent.contentOffset.y;
        if (e.nativeEvent.contentInset) insets.current = e.nativeEvent.contentInset;
        scrubber.current?.follow(offsetY.current / Math.max(1, total - viewport.current));
        if (onChrome) {
          const shown = chrome.step.update(offsetY.current) ?? chrome.shown;
          const atTop = offsetY.current <= 4;
          if (shown !== chrome.shown || atTop !== chrome.atTop)
            onChrome((chrome.shown = shown), (chrome.atTop = atTop));
        }
      }}
      scrollEventThrottle={32}
      renderItem={({ item, index, target }) =>
        item.type === "heading" ? (
          monthHeading(item.monthKey, target === "StickyHeader")
        ) : (
          <View style={{ flexDirection: "row", height: grid.heights[index] }}>
            {item.ids.map((id, k) => {
              const p = photos[grid.firstIndex[index] + k];
              const label = [p?.name, dateLabel(t, p?.takenAt ?? null)].filter(Boolean).join(", ") || t("photos.tile");
              return (
                <CachedTile
                  // By place in the row, not by photo: after a column step the same image views take the new
                  // photos (drawn from memory), instead of hundreds of views unmounting and mounting.
                  key={k}
                  photoId={id}
                  size={grid.heights[index]}
                  width={item.widths[k]}
                  dense={dense}
                  video={p?.kind === "video"}
                  hidden={id === hidden}
                  focus={focusAsk.id === id ? focusAsk.n : 0}
                  label={label}
                  onPress={() => openAt(grid.firstIndex[index] + k)}
                />
              );
            })}
          </View>
        )
      }
    />
  );

  return (
    // Clipped, so a grid scaled up or a layer reaching past the view never draws over the bars around it.
    <View ref={box} style={{ flex: 1, overflow: "hidden" }} onLayout={measure}>
      {onPinch ? (
        <GestureDetector gesture={pinch}>
          <Animated.View
            style={{
              flex: 1,
              // Scaled about the pinch point: move it to the centre, scale, move back.
              transform: reduceMotion
                ? []
                : [
                    { translateX: shiftX },
                    { translateY: shiftY },
                    { translateX: focusX },
                    { translateY: focusY },
                    {
                      scale: Animated.multiply(
                        fingers.interpolate({ inputRange: BAND.input, outputRange: BAND.output, extrapolate: "clamp" }),
                        settle,
                      ),
                    },
                    { translateX: Animated.multiply(focusX, -1) },
                    { translateY: Animated.multiply(focusY, -1) },
                  ],
            }}
          >
            {body}
            {layers.length ? (
              <Animated.View
                pointerEvents="none"
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[
                  StyleSheet.absoluteFill,
                  {
                    transform: [
                      { translateX: innerX },
                      { translateY: innerY },
                      { translateX: focusX },
                      { translateY: focusY },
                      { scale: innerScale },
                      { translateX: Animated.multiply(focusX, -1) },
                      { translateY: Animated.multiply(focusY, -1) },
                    ],
                  },
                ]}
              >
                {layers.map((l) => (
                  <Animated.View key={l.dir} style={[StyleSheet.absoluteFill, { opacity: l.opacity }]}>
                    {l.layer.rows.map((r) =>
                      r.type === "heading" ? (
                        <View
                          key={r.key}
                          style={{
                            position: "absolute",
                            left: r.x + r.width / 2 - width / 2,
                            top: r.y + r.height / 2 - headingHeight / 2,
                            width,
                            transform: [{ scale: l.layer.f }],
                          }}
                        >
                          {monthHeading(r.monthKey, false)}
                        </View>
                      ) : (
                        <View
                          key={r.key}
                          style={{
                            position: "absolute",
                            left: r.x,
                            top: r.y,
                            width: r.width,
                            height: r.height,
                            backgroundColor: colors.canvas,
                          }}
                        >
                          {r.tiles.map((tile) => {
                            const uri = media.thumbSaved(tile.id);
                            return (
                              <View
                                key={tile.id}
                                style={{
                                  position: "absolute",
                                  left: tile.x,
                                  width: tile.width,
                                  height: r.height,
                                  // The list's gap between tiles, at the layer's scale.
                                  padding: (l.dense ? 0.5 : 1) * l.layer.f,
                                }}
                              >
                                <View style={{ flex: 1, backgroundColor: colors.placeholder, overflow: "hidden" }}>
                                  {uri ? <CroppedImage uri={uri} thumb /> : null}
                                </View>
                              </View>
                            );
                          })}
                        </View>
                      ),
                    )}
                  </Animated.View>
                ))}
              </Animated.View>
            ) : null}
          </Animated.View>
        </GestureDetector>
      ) : (
        body
      )}
      {byMonth && grid.months.length > 1 ? (
        // The track starts below a title laid over the grid.
        <View
          pointerEvents="box-none"
          style={{ position: "absolute", top: topInset ?? 0, bottom: safeBottom, left: 0, right: 0 }}
        >
          <Scrubber
            ref={scrubber}
            label={t("photos.scrubber")}
            bubble={(f) => monthLabel(monthAt(grid, f)?.monthKey ?? "undated")}
            onScrub={scrubTo}
            onStep={(dir) => {
              let cur = 0;
              grid.months.forEach((m, i) => (grid.offsets[m.row] <= offsetY.current + 1 ? (cur = i) : 0));
              const next = grid.months[Math.max(0, Math.min(grid.months.length - 1, cur + dir))];
              list.current?.scrollToIndex({ index: next.row, animated: true });
            }}
          />
        </View>
      ) : null}
    </View>
  );
}
