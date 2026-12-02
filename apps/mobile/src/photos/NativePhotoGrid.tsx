import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { View, processColor } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { useApp } from "../app/AppContext";
import { TAB_BAR, useTabClearance } from "../navigation/clearance";
import { spacing, type } from "../theme/theme";
import { useTheme } from "../theme/useTheme";
import { usePullRefresh } from "../ui/usePullRefresh";
import { gridItems, gridLayout, monthTitle, sameItems } from "./gridData";
import { monthAt, rowOfPhoto } from "./layout";
import { NativeGridView, type NativeGridHandle } from "./nativeGridView";
import { COLUMN_STEPS, DENSE_FROM, type Columns } from "./pinch";
import type { PhotoGridProps } from "./PhotoGrid";
import { Scrubber, type ScrubberHandle } from "./Scrubber";
import { useGrids } from "./useGrids";
import { tileFrame } from "./zoomFrame";
import { registerZoomOrigin, zoomOpening, type ZoomOrigin } from "./zoomOrigin";

const color = (c: string) => processColor(c) as number | null;

/** The ladder's other column counts, nearest to `columns` first: the ones a pinch reaches first are sent first. */
const byDistance = (columns: number) => {
  const at = COLUMN_STEPS.indexOf(columns as Columns);
  return [...COLUMN_STEPS]
    .filter((c) => c !== columns)
    .sort((a, b) => Math.abs(COLUMN_STEPS.indexOf(a) - at) - Math.abs(COLUMN_STEPS.indexOf(b) - at));
};

/**
 * The photo grid drawn by the platform (modules/photo-grid): scrolling, thumbnails and the pinch between column
 * counts all run natively. This side sends the photos and every column count's rows (built by layout.ts), fetches
 * thumbnails the phone has not saved yet, and keeps the viewer's zoom origin, scrubber and title in step.
 */
export function NativePhotoGrid({
  photos,
  byMonth,
  continuous,
  columns = 3,
  aspect,
  places,
  onOpen,
  onPinch,
  header,
  onRefresh,
  refreshing,
  topInset,
  onAtTop,
  onVisible,
}: PhotoGridProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { media } = useApp();
  const { grid, gridFor, aspectGrid, width } = useGrids(photos, { byMonth, continuous, columns, aspect });
  const clearance = useTabClearance();
  const safeBottom = Math.max(useSafeAreaInsets().bottom, clearance);
  // A grid under a title laid over it sets its own insets; one under a navigation bar lets the system clear the bars.
  const manualInset = topInset !== undefined;
  const bottomRoom = manualInset ? safeBottom : Math.max(0, clearance - TAB_BAR);
  const pull = usePullRefresh(onRefresh, refreshing ?? false);
  const native = useRef<NativeGridHandle>(null);
  const box = useRef<ComponentRef<typeof View>>(null);
  const scrubber = useRef<ScrubberHandle>(null);
  const [headerBody, setHeaderBody] = useState(0);
  const headerHeight = (topInset ?? 0) + headerBody;

  const { items, monthIndex } = useMemo(() => gridItems(photos, t, places, media.thumbDir), [photos, t, places, media]);

  // The photos, then the grid on screen at once, then the other column counts a tick apart, nearest first.
  const sent = useRef({
    items: null as typeof items | null,
    grids: gridFor,
    aspect: aspectGrid,
    keys: new Set<number>(),
  });
  // Android can mount the native view after the first calls, which then find no view: send it all again a
  // frame later. iOS mounts in time, so its calls never fail.
  const [attempt, setAttempt] = useState(0);
  const retrying = useRef(false);
  useEffect(() => {
    const g = native.current;
    if (!g) return;
    const s = sent.current;
    const retry = () => {
      s.items = null;
      // About a second of frames: past that the view is not coming.
      if (retrying.current || attempt > 60) return;
      retrying.current = true;
      setTimeout(() => {
        retrying.current = false;
        setAttempt((n) => n + 1);
      }, 16);
    };
    if (s.items && s.items !== items && sameItems(s.items, items)) s.items = items;
    if (s.items !== items) {
      g.setItems(items).catch(retry);
      Object.assign(s, { items, grids: gridFor, aspect: aspectGrid, keys: new Set<number>() });
    }
    if (s.grids !== gridFor) Object.assign(s, { grids: gridFor, keys: new Set<number>() });
    if (s.aspect !== aspectGrid) {
      s.aspect = aspectGrid;
      s.keys.delete(0);
    }
    const send = (key: number) => {
      const grid = key === 0 ? aspectGrid : gridFor(key);
      if (s.keys.has(key) || !grid) return;
      s.keys.add(key);
      g.setLayout(gridLayout(grid, key, width, monthIndex)).catch(retry);
    };
    send(aspect ? 0 : columns);
    if (!onPinch) return;
    const rest = byDistance(columns);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = (k: number) => {
      if (k >= rest.length) return;
      send(rest[k]);
      timer = setTimeout(() => next(k + 1), 16);
    };
    timer = setTimeout(() => next(0), 50);
    return () => clearTimeout(timer);
  }, [items, monthIndex, gridFor, aspectGrid, aspect, columns, width, onPinch, attempt]);

  // Thumbnails not saved yet: the native side asks for those it shows and lets go of those scrolled away.
  const waiting = useRef(new Map<number, () => void>());
  const ready = useRef({ set: new Set<number>(), timer: undefined as ReturnType<typeof setTimeout> | undefined });
  useEffect(() => {
    const w = waiting.current;
    return () => {
      w.forEach((off) => off());
      w.clear();
    };
  }, [photos]);
  useEffect(() => () => clearTimeout(ready.current.timer), []);
  const arrived = (i: number) => {
    const r = ready.current;
    r.set.add(i);
    if (r.timer) return;
    r.timer = setTimeout(() => {
      r.timer = undefined;
      const list = [...r.set];
      r.set.clear();
      void native.current?.thumbsReady(list);
    }, 100);
  };
  const onThumbs = (need: number[], drop: number[]) => {
    const w = waiting.current;
    for (const i of drop) {
      w.get(i)?.();
      w.delete(i);
    }
    for (const i of need) {
      const id = photos[i]?.photoId;
      // A thumbnail the cache knows but the disk lost stays a placeholder rather than being asked for forever.
      if (!id || w.has(i) || media.thumb(id)) continue;
      const off = media.watch(id, () => {
        off();
        w.delete(i);
        arrived(i);
      });
      w.set(i, off);
    }
  };

  // Where the viewer grows from and flies back to (zoomOrigin.ts): the same layout math, the offset from the
  // native grid's scroll events and where the grid sits in the window.
  const offsetY = useRef(0);
  const maxY = useRef(0);
  const viewport = useRef(1);
  const place = useRef({ x: 0, y: 0 });
  const measure = () => box.current?.measureInWindow((x, y) => (place.current = { x, y }));
  const latest = useRef({ grid, photos, headerHeight, topInset, bottomRoom });
  latest.current = { grid, photos, headerHeight, topInset, bottomRoom };
  const zoom = useMemo<ZoomOrigin>(() => {
    const indexOf = (id: string) => latest.current.photos.findIndex((p) => p.photoId === id);
    return {
      frameOf(id) {
        const { grid: g, photos: ps, headerHeight: hh } = latest.current;
        const i = indexOf(id);
        const tile =
          i < 0
            ? null
            : tileFrame(g, i, {
                ...place.current,
                height: viewport.current,
                scrollY: offsetY.current,
                headerHeight: hh,
              });
        if (!tile) return null;
        const p = ps[i];
        return { ...tile, aspect: p.width && p.height ? p.width / p.height : tile.width / tile.height };
      },
      reveal(id) {
        const { grid: g, headerHeight: hh, topInset: inset = 0, bottomRoom: below } = latest.current;
        const i = indexOf(id);
        const row = i < 0 ? -1 : rowOfPhoto(g, i);
        if (row < 0) return;
        const top = hh + g.offsets[row];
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
        void native.current?.scrollTo(offsetY.current, false);
      },
      hide(id) {
        void native.current?.setHidden(id ? indexOf(id) : -1);
      },
      focus(id) {
        void native.current?.focus(indexOf(id));
      },
    };
  }, []);
  useEffect(() => registerZoomOrigin(zoom), [zoom]);

  const atTop = useRef(true);
  const style = useMemo(
    () => ({
      canvas: color(colors.canvas),
      placeholder: color(colors.placeholder),
      ink: color(colors.ink),
      muted: color(colors.muted),
      titleSize: type["title-3"].size,
      placeSize: type.subheadline.size,
      padding: spacing.page,
    }),
    [colors],
  );

  return (
    <View ref={box} style={{ flex: 1 }} onLayout={measure}>
      <NativeGridView
        ref={native}
        style={{ flex: 1 }}
        columns={columns}
        aspect={!!aspect}
        ladder={[...COLUMN_STEPS]}
        denseFrom={DENSE_FROM}
        insetTop={topInset ?? 0}
        insetBottom={bottomRoom}
        automaticInsets={!manualInset}
        headerHeight={headerBody}
        pinchEnabled={!!onPinch}
        refreshEnabled={!!onRefresh}
        refreshing={pull.refreshing}
        gridStyle={style}
        onLayout={(e) => (viewport.current = e.nativeEvent.layout.height)}
        onTap={(e) => {
          const index = e.nativeEvent.index;
          measure();
          const id = photos[index]?.photoId;
          if (id) zoomOpening(zoom, id);
          onOpen(index);
        }}
        onVisible={(e) => {
          const a = photos[e.nativeEvent.first];
          const b = photos[e.nativeEvent.last];
          if (onVisible && a && b) onVisible(a, b);
        }}
        onGridScroll={(e) => {
          const { y, max } = e.nativeEvent;
          offsetY.current = y;
          maxY.current = max;
          scrubber.current?.follow(y / Math.max(1, max));
          const top = y <= 4;
          if (top !== atTop.current) onAtTop?.((atTop.current = top));
        }}
        onColumns={(e) => onPinch?.(e.nativeEvent.columns as Columns)}
        onThumbs={(e) => onThumbs(e.nativeEvent.need, e.nativeEvent.drop)}
        onRefresh={() => pull.onRefresh?.()}
      >
        {header ? (
          // Mounted natively above the first row, so it scrolls with the photos as a list header does.
          <View
            collapsable={false}
            style={{ position: "absolute", top: 0, left: 0, right: 0 }}
            onLayout={(e) => setHeaderBody(e.nativeEvent.layout.height)}
          >
            {header}
          </View>
        ) : null}
      </NativeGridView>
      {byMonth && grid.months.length > 1 ? (
        // The track starts below a title laid over the grid.
        <View
          pointerEvents="box-none"
          style={{ position: "absolute", top: topInset ?? 0, bottom: safeBottom, left: 0, right: 0 }}
        >
          <Scrubber
            ref={scrubber}
            label={t("photos.scrubber")}
            bubble={(f) => monthTitle(t, monthAt(grid, f)?.monthKey ?? "undated")}
            onScrub={(f) => void native.current?.scrollTo(f * maxY.current, false)}
            onStep={(dir) => {
              let cur = 0;
              grid.months.forEach((m, i) => (grid.offsets[m.row] <= offsetY.current + 1 ? (cur = i) : 0));
              const next = grid.months[Math.max(0, Math.min(grid.months.length - 1, cur + dir))];
              void native.current?.scrollTo(headerHeight + grid.offsets[next.row], true);
            }}
          />
        </View>
      ) : null}
    </View>
  );
}
