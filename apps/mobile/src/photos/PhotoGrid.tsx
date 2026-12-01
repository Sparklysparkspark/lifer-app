import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactElement } from "react";
import { AccessibilityInfo, Animated, Text, View, useWindowDimensions } from "react-native";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useTranslation } from "react-i18next";
import { MONTH_KEYS } from "../labels";
import { spacing, type } from "../theme/theme";
import { useTheme } from "../theme/useTheme";
import { CachedTile } from "./CachedTile";
import { haptics } from "../ui/haptics";
import { buildGrid, monthAt, rowOfPhoto, type Grid, type Shaped } from "./layout";
import { DENSE_FROM, liveScale, pinchGate, rebase, type Columns } from "./pinch";
import { Scrubber, type ScrubberHandle } from "./Scrubber";
import { scrollChrome } from "./scrollChrome";
import { tileFrame } from "./zoomFrame";
import { registerZoomOrigin, zoomOpening, type ZoomOrigin } from "./zoomOrigin";
import { usePullRefresh } from "../ui/usePullRefresh";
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
  /** With `byMonth`: one seamless grid, no headings, the scrubber still names the month. */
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

/** A virtualized grid with fixed row heights, so 60,000 photos scroll without measuring. */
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
  const pull = usePullRefresh(onRefresh, refreshing ?? false);
  // The heading grows with Dynamic Type and wraps to two lines; its row height is fixed so the list can skip measuring.
  const lines = scale > 1.3 ? 3 : 1;
  const headingHeight = Math.round(18 + 26 * Math.min(scale, 3.2) * lines);
  const grid = useMemo<Grid>(
    () =>
      buildGrid(
        photos,
        { width, headingHeight, withHeadings: !!byMonth && !continuous },
        aspect ? { aspect: sizeClassOf(width) === "compact" ? 130 : 200 } : { columns },
      ),
    [photos, width, headingHeight, byMonth, continuous, aspect, columns],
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

  // The photo under the fingers stays there: remember it when a step commits, then scroll it back once the new grid is laid out.
  const headerHeight = useRef(0);
  const anchor = useRef<{ index: number; y: number } | null>(null);
  const fade = useRef(new Animated.Value(1)).current;
  const reduceMotion = useRef(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then((v) => (reduceMotion.current = v));
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", (v) => (reduceMotion.current = v));
    return () => sub.remove();
  }, []);
  const latest = useRef({ grid, columns, width, photos, onVisible, topInset });
  latest.current = { grid, columns, width, photos, onVisible, topInset };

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
        const { grid: g, topInset: inset = 0 } = latest.current;
        const i = indexOf(id);
        const row = i < 0 ? -1 : rowOfPhoto(g, i);
        if (row < 0) return;
        const top = headerHeight.current + g.offsets[row];
        const bottom = top + g.heights[row];
        // A row under the title laid over the grid counts as out of view.
        const to =
          top < offsetY.current + inset
            ? top - inset
            : bottom > offsetY.current + viewport.current
              ? bottom - viewport.current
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
  // Stable for the list's lifetime: a viewability callback cannot change on the fly.
  const viewable = useRef(({ viewableItems }: { viewableItems: { index: number | null }[] }) => {
    const { grid: g, photos: ps, onVisible: report } = latest.current;
    const rows = viewableItems.flatMap((v) =>
      v.index !== null && g.rows[v.index]?.type === "photos" ? [v.index] : [],
    );
    if (!report) return;
    if (!rows.length) return;
    const lo = Math.min(...rows);
    const hi = Math.max(...rows);
    const last = g.rows[hi];
    const a = ps[g.firstIndex[lo]];
    const b = ps[g.firstIndex[hi] + (last.type === "photos" ? last.ids.length - 1 : 0)];
    if (a && b) report(a, b);
  }).current;

  // Outlives gesture rebuilds: a column change re-renders mid-pinch, and a fresh gate would count the scale again.
  const gate = useRef(pinchGate()).current;
  // The grid scales live around the fingers between steps (Reduce Motion keeps the instant step). Set from JS
  // with setValue, which renders nothing; React renders only at a column step.
  const live = useRef(new Animated.Value(1)).current;
  const focusX = useRef(new Animated.Value(0)).current;
  const focusY = useRef(new Animated.Value(0)).current;
  const base = useRef(1);
  // The columns this gesture last stepped to, ahead of the re-render that applies them.
  const stepped = useRef(3);
  // Taps are ignored while pinching (a lifted finger is not a tap); badges hide.
  const [pinching, setPinching] = useState(false);
  const pinchingNow = useRef(false);
  const pinch = useMemo(() => {
    return Gesture.Pinch()
      .runOnJS(true)
      .onBegin(() => {
        gate.begin(latest.current.columns);
        anchor.current = null;
        base.current = 1;
        stepped.current = latest.current.columns;
        pinchingNow.current = true;
      })
      .onStart((e) => {
        setPinching(true);
        focusX.setValue(e.focalX - latest.current.width / 2);
        focusY.setValue(e.focalY - viewport.current / 2);
      })
      .onUpdate((e) => {
        const next = gate.update(e.scale);
        if (next !== null) {
          base.current = rebase(base.current, stepped.current, next);
          stepped.current = next;
        }
        if (!reduceMotion.current) live.setValue(liveScale(e.scale, base.current));
        if (next === null) return;
        const { grid: g, columns: c, width: w } = latest.current;
        const y = offsetY.current + e.focalY - headerHeight.current;
        let row = 0;
        while (row + 1 < g.offsets.length && g.offsets[row + 1] <= y) row++;
        const r = g.rows[row];
        if (r?.type === "photos") {
          const at = Math.min(r.ids.length - 1, Math.floor(e.focalX / (w / c)));
          anchor.current = { index: g.firstIndex[row] + at, y: e.focalY };
        }
        haptics.step();
        if (!reduceMotion.current)
          Animated.sequence([
            Animated.timing(fade, { toValue: 0.6, duration: 60, useNativeDriver: true }),
            Animated.timing(fade, { toValue: 1, duration: 140, useNativeDriver: true }),
          ]).start();
        onPinch?.(next);
      })
      .onFinalize(() => {
        Animated.spring(live, { toValue: 1, useNativeDriver: true, bounciness: 0, speed: 16 }).start();
        setPinching(false);
        // The fingers lifting land just after the gesture ends.
        setTimeout(() => (pinchingNow.current = false), 250);
      });
  }, [onPinch, fade, gate, live, focusX, focusY]);

  // F-4: a change of columns or width that is not a pinch (the View menu, a rotation, a fold opening) keeps the
  // photo at the top of the view there, by photo, not by row number.
  const shape = `${columns}:${width}:${!!aspect}`;
  const before = useRef({ grid, shape });
  useEffect(() => {
    const was = before.current;
    before.current = { grid, shape };
    let a = anchor.current;
    anchor.current = null;
    if (!a && was.shape !== shape) {
      const y = offsetY.current - headerHeight.current;
      let row = 0;
      while (row + 1 < was.grid.offsets.length && was.grid.offsets[row + 1] <= y) row++;
      if (row > 0 && was.grid.rows[row]?.type === "photos") a = { index: was.grid.firstIndex[row], y: -1 };
    }
    if (!a) return;
    const row = rowOfPhoto(grid, a.index);
    if (row < 0) return;
    const top = headerHeight.current + grid.offsets[row];
    list.current?.scrollToOffset({
      offset: Math.max(0, a.y < 0 ? top : top + grid.heights[row] / 2 - a.y),
      animated: false,
    });
  }, [grid, shape]);

  const body = (
    <FlashList
      ref={list}
      data={grid.rows}
      keyExtractor={(r) => r.key}
      extraData={`${hidden}:${pinching}:${focusAsk.n}`}
      getItemType={(r) => r.type}
      contentInsetAdjustmentBehavior={underBar || topInset !== undefined ? "never" : "automatic"}
      keyboardDismissMode="on-drag"
      ListFooterComponent={footer}
      ListHeaderComponent={
        header || topInset ? (
          <View onLayout={(e) => (headerHeight.current = e.nativeEvent.layout.height)}>
            {topInset ? <View style={{ height: topInset }} /> : null}
            {header}
          </View>
        ) : undefined
      }
      ListEmptyComponent={empty}
      stickyHeaderIndices={grid.headings}
      stickyHeaderConfig={stickyTop !== undefined ? { offset: stickyTop } : undefined}
      onViewableItemsChanged={onVisible ? viewable : undefined}
      progressViewOffset={topInset}
      drawDistance={dense ? 600 : 400}
      onRefresh={pull.onRefresh}
      refreshing={pull.refreshing}
      onLayout={(e) => (viewport.current = e.nativeEvent.layout.height)}
      onScroll={(e) => {
        offsetY.current = e.nativeEvent.contentOffset.y;
        scrubber.current?.follow(offsetY.current / Math.max(1, total - viewport.current));
        if (onChrome) {
          const shown = chrome.step.update(offsetY.current) ?? chrome.shown;
          const atTop = offsetY.current <= 4;
          if (shown !== chrome.shown || atTop !== chrome.atTop)
            onChrome((chrome.shown = shown), (chrome.atTop = atTop));
        }
      }}
      scrollEventThrottle={32}
      renderItem={({ item, index }) =>
        item.type === "heading" ? (
          <View
            accessible
            accessibilityRole="header"
            style={{
              height: headingHeight,
              justifyContent: "flex-end",
              paddingHorizontal: spacing.page,
              paddingBottom: 6,
              backgroundColor: colors.canvas,
            }}
          >
            <Text
              numberOfLines={lines}
              style={{ color: colors.ink, fontSize: type["title-3"].size, fontWeight: "700" }}
            >
              {monthLabel(item.monthKey)}
              {places?.[item.monthKey] ? (
                <Text
                  style={{ color: colors.muted, fontSize: type.subheadline.size, fontWeight: "400" }}
                >{`  ${places[item.monthKey]}`}</Text>
              ) : null}
            </Text>
          </View>
        ) : (
          <View style={{ flexDirection: "row", height: grid.heights[index] }}>
            {item.ids.map((id, k) => {
              const p = photos[grid.firstIndex[index] + k];
              const label = [p?.name, dateLabel(t, p?.takenAt ?? null)].filter(Boolean).join(", ") || t("photos.tile");
              return (
                <CachedTile
                  key={id}
                  photoId={id}
                  size={grid.heights[index]}
                  width={item.widths[k]}
                  dense={dense}
                  video={p?.kind === "video"}
                  hidden={id === hidden}
                  badges={!pinching}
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
    <View ref={box} style={{ flex: 1 }} onLayout={measure}>
      {onPinch ? (
        <GestureDetector gesture={pinch}>
          <Animated.View
            style={{
              flex: 1,
              opacity: fade,
              // Scaled about the pinch point: move it to the centre, scale, move back.
              transform: [
                { translateX: focusX },
                { translateY: focusY },
                { scale: live },
                { translateX: Animated.multiply(focusX, -1) },
                { translateY: Animated.multiply(focusY, -1) },
              ],
            }}
          >
            {body}
          </Animated.View>
        </GestureDetector>
      ) : (
        body
      )}
      {byMonth && grid.months.length > 1 ? (
        // The track starts below a title laid over the grid.
        <View
          pointerEvents="box-none"
          style={{ position: "absolute", top: topInset ?? 0, bottom: 0, left: 0, right: 0 }}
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
