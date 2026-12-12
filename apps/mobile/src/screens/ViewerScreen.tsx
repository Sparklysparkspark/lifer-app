import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Animated,
  BackHandler,
  FlatList,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type ScrollViewInstance,
} from "react-native";
import { Image } from "expo-image";
import { VideoView, useVideoPlayer } from "expo-video";
import { StatusBar } from "expo-status-bar";
import * as ScreenOrientation from "expo-screen-orientation";
import { useIsFocused } from "@react-navigation/native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useApp } from "../app/AppContext";
import { shareDisplayCopy } from "../app/share";
import { dateText, timeText } from "../format/dates";
import { useNav, type RootParams } from "../navigation/types";
import { CachedTile } from "../photos/CachedTile";
import { INFO_DISTANCE, MIN_SCALE, shouldDismiss } from "../photos/dismiss";
import { captureByPhoto } from "../store/library";
import { aspectsAmong, videoIdsAmong } from "../store/browse";
import { isTap, type TouchStart } from "../photos/isTap";
import { videoFile } from "../media/video";
import { MediaHttpError } from "../media/cache";
import { useLocal } from "../app/AppContext";
import { getSpecies } from "../store/marks";
import { BACKDROP, ON_BACKDROP, type } from "../theme/theme";
import { filmstripSide, reduceMotionNow, useReduceMotion } from "../photos/viewerChrome";
import { fitRect, morph, zoomAfterResize, type Rect, type ZoomView } from "../photos/zoomFrame";
import { endZoom, zoomOriginFor, zoomOriginLive, type ZoomTile } from "../photos/zoomOrigin";
import { MIN_TOUCH } from "../theme/theme";
import { Button, RoundButton, Spinner, showActions } from "../ui";

type FullState = "idle" | "loading" | "offline" | "unavailable" | "done";

function Player({ uri, width, height, active }: { uri: string; width: number; height: number; active: boolean }) {
  const player = useVideoPlayer(uri, (p) => p.play());
  // Swiped away, it pauses; it never plays off screen.
  useEffect(() => {
    if (!active) player.pause();
  }, [active, player]);
  return <VideoView player={player} style={{ width, height }} contentFit="contain" nativeControls />;
}

/** A video: its thumbnail and a play button, then the video, fetched from the hub when asked for. */
function VideoPage({
  id,
  width,
  height,
  label,
  active,
}: {
  id: string;
  width: number;
  height: number;
  label: string;
  active: boolean;
}) {
  const { api, media } = useApp();
  const { t } = useTranslation();
  const [thumb, setThumb] = useState(() => media.thumb(id));
  useEffect(() => media.watch(id, setThumb), [media, id]);
  const [uri, setUri] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "offline" | "unplayable" | "failed">("idle");
  const play = () => {
    if (!api) return setState("offline");
    setState("loading");
    videoFile(api, id).then(setUri, (e) =>
      setState(e instanceof MediaHttpError ? (e.status === 415 ? "unplayable" : "failed") : "offline"),
    );
  };
  if (uri) return <Player uri={uri} width={width} height={height} active={active} />;
  const note =
    state === "offline"
      ? t("viewer.videoOffline")
      : state === "unplayable"
        ? t("viewer.videoUnplayable")
        : state === "failed"
          ? t("viewer.videoFailed")
          : null;
  return (
    <View style={{ width, height, justifyContent: "center", alignItems: "center" }}>
      {thumb ? (
        <Image
          source={{ uri: thumb }}
          contentFit="contain"
          style={StyleSheet.absoluteFill}
          {...IN_MEMORY}
          accessibilityLabel={label}
          accessibilityIgnoresInvertColors
        />
      ) : null}
      {state === "loading" ? (
        <Spinner label={t("viewer.videoLoading")} />
      ) : (
        <RoundButton icon="play" label={t("viewer.playVideo")} size={64} onPhoto onPress={play} />
      )}
      {note ? (
        <Text
          style={{ position: "absolute", bottom: 150, left: 24, right: 24, textAlign: "center", color: ON_BACKDROP }}
        >
          {note}
        </Text>
      ) : null}
    </View>
  );
}

function ViewerPage({
  id,
  width,
  height,
  fullUri,
  label,
  onTap,
  tapLabel,
  onZoom,
  knownAspect,
}: {
  id: string;
  width: number;
  height: number;
  /** The photo's shape from the library, so its frame is right before any picture loads. */
  knownAspect: number | undefined;
  fullUri: string | undefined;
  label: string;
  onTap: () => void;
  /** The screen reader action that shows or hides the controls. */
  tapLabel: string;
  onZoom: (id: string, zoomed: boolean) => void;
}) {
  const { media } = useApp();
  const { t } = useTranslation();
  // A saved display copy is known at once, so the page is sharp from its first frame.
  const [uri, setUri] = useState<string | null>(() => media.displayNow(id));
  const [thumb, setThumb] = useState(() => media.thumb(id));
  const [failed, setFailed] = useState(false);
  // The zoom view's content is the photo alone, so pan and zoom stop at its edges.
  const [loadedAspect, setAspect] = useState<number | null>(null);
  const aspect = knownAspect ?? loadedAspect;
  const fit = aspect ? fitRect(aspect, { width, height }) : { width, height };
  // A tap anywhere on the page (photo or the black around it) toggles the controls; a pinch or drag does not.
  const touch = useRef<TouchStart | null>(null);
  // A rotation rebuilds the zoom view at the new size (a live one keeps its old content size and stops panning),
  // then zooms back to the spot that was centred.
  const scroller = useRef<ScrollViewInstance>(null);
  const view = useRef<ZoomView | null>(null);
  const restore = useRef<Rect | null>(null);
  useLayoutEffect(() => {
    const was = view.current;
    if (was && (was.box.width !== width || was.box.height !== height))
      restore.current = zoomAfterResize(was, fit, { width, height });
  }, [width, height]); // eslint-disable-line react-hooks/exhaustive-deps
  const measure = (e: { source: { width: number; height: number } }) => {
    if (e.source.width > 0 && e.source.height > 0) setAspect(e.source.width / e.source.height);
  };
  // A purged or undrawable saved copy is dropped and fetched once on its own; after that the person decides.
  const [tries, setTries] = useState(0);
  useEffect(() => media.watch(id, setThumb), [media, id]);
  useEffect(() => {
    let alive = true;
    setFailed(false);
    void media.display(id, tries > 0).then((u) => {
      if (!alive) return;
      setUri(u);
      setFailed(!u);
    });
    return () => {
      alive = false;
    };
  }, [media, id, tries]);
  // The thumbnail holds the frame at its final size and the sharp copy fades in over it, so nothing jumps (L9).
  const top = fullUri ?? uri;
  const shown = top ?? thumb;
  const drawFailed = () => {
    if (fullUri) return;
    setUri(null);
    if (tries === 0) setTries(1);
    else setFailed(true);
  };
  const toggle = { name: TOGGLE_ACTION, label: tapLabel };
  const image = shown ? (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      // iPhone puts the action on the page around the scroll view; Android's image carries it.
      accessibilityActions={Platform.OS === "ios" ? undefined : [toggle]}
      onAccessibilityAction={Platform.OS === "ios" ? undefined : onTap}
      style={Platform.OS === "ios" ? { width: fit.width, height: fit.height } : { width, height }}
    >
      {thumb ? (
        <Image
          accessible={false}
          source={{ uri: thumb }}
          contentFit="contain"
          style={StyleSheet.absoluteFill}
          transition={0}
          onLoad={measure}
          {...IN_MEMORY}
          accessibilityIgnoresInvertColors
        />
      ) : null}
      {top ? (
        <Image
          accessible={false}
          source={{ uri: top }}
          contentFit="contain"
          style={StyleSheet.absoluteFill}
          transition={SHARPEN_MS}
          {...SHARP}
          onLoad={measure}
          onError={drawFailed}
          accessibilityIgnoresInvertColors
        />
      ) : null}
    </View>
  ) : null;
  return (
    <View style={{ width, height, justifyContent: "center" }}>
      {Platform.OS === "ios" ? (
        // Pinch to zoom is the platform scroll view's on iPhone. No Pressable around it: that takes the pinch.
        <View
          accessible
          accessibilityRole="imagebutton"
          accessibilityLabel={label}
          accessibilityActions={[toggle]}
          onAccessibilityAction={onTap}
          style={{ width, height }}
        >
          <ScrollView
            key={`${width}x${height}`}
            ref={scroller}
            testID="viewer-zoom"
            maximumZoomScale={5}
            minimumZoomScale={1}
            // No bounce past the photo's edges or below fit to screen; unzoomed, no drag that swallows the close.
            bounces={false}
            bouncesZoom={false}
            centerContent
            scrollEventThrottle={16}
            onLayout={() => {
              const r = restore.current;
              restore.current = null;
              if (r) scroller.current?.scrollResponderZoomTo({ ...r, animated: false });
            }}
            onScroll={(e) => {
              const n = e.nativeEvent;
              const scale = n.zoomScale ?? 1;
              view.current = { scale, x: n.contentOffset.x, y: n.contentOffset.y, fit, box: { width, height } };
              onZoom(id, scale > 1.01);
            }}
            onTouchStart={(e) => {
              const n = e.nativeEvent;
              touch.current = n.touches.length > 1 ? null : { x: n.pageX, y: n.pageY, at: Date.now() };
            }}
            onTouchEnd={(e) => {
              const start = touch.current;
              touch.current = null;
              const n = e.nativeEvent;
              if (start && isTap(start, { x: n.pageX, y: n.pageY, at: Date.now() })) onTap();
            }}
            showsHorizontalScrollIndicator={false}
            showsVerticalScrollIndicator={false}
            style={{ width, height }}
            contentContainerStyle={{ width: fit.width, height: fit.height }}
          >
            {image}
          </ScrollView>
        </View>
      ) : (
        // Android has no platform zoom view: pinch and drag come from gesture-handler.
        <AndroidZoom width={width} height={height} fit={fit} onTap={onTap} onZoom={(z) => onZoom(id, z)}>
          {image}
        </AndroidZoom>
      )}
      {failed && !fullUri ? (
        <View
          pointerEvents="box-none"
          style={{ position: "absolute", left: 24, right: 24, bottom: 150, alignItems: "center", gap: 6 }}
        >
          <Text style={{ color: ON_BACKDROP, fontSize: type.footnote.size, textAlign: "center" }}>
            {t(shown ? "viewer.previewFailed" : "viewer.notSaved")}
          </Text>
          <Button label={t("viewer.retry")} variant="secondary" compact onPress={() => setTries((n) => n + 1)} />
        </View>
      ) : null}
    </View>
  );
}

function AndroidZoom({
  children,
  width,
  height,
  fit,
  onTap,
  onZoom,
}: {
  children: React.ReactNode;
  width: number;
  height: number;
  fit: { width: number; height: number };
  onTap: () => void;
  onZoom: (zoomed: boolean) => void;
}) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded only on Android, so iPhone never pulls it in
  const { ZoomView } = require("../photos/AndroidZoom") as typeof import("../photos/AndroidZoom");
  return (
    <ZoomView width={width} height={height} fit={fit} onTap={onTap} onZoom={onZoom}>
      {children}
    </ZoomView>
  );
}

/**
 * The photo in flight between its grid tile and its full-screen frame: a clip laid out at the full-screen frame and
 * transformed onto the tile, the picture inside counter-scaled so it keeps its shape while the crop opens out.
 * It carries the drag's transform too, so it takes over from a dragged page without a jump.
 */
function FlightLayer({
  flight,
  width,
  height,
  progress,
  drag,
}: {
  flight: Flight;
  width: number;
  height: number;
  progress: Animated.Value;
  /** The drag's transform, shared with the pager. */
  drag: React.ComponentProps<typeof Animated.View>["style"];
}) {
  const { media } = useApp();
  const fit = fitRect(flight.aspect, { width, height });
  const m = morph(flight, fit);
  const tween = (from: number, to: number) => progress.interpolate({ inputRange: [0, 1], outputRange: [from, to] });
  const clipX = tween(m.scaleX, 1);
  const clipY = tween(m.scaleY, 1);
  const picture = tween(m.image, 1);
  const thumb = media.thumb(flight.id);
  const sharp = media.displayNow(flight.id);
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, drag]}
    >
      <Animated.View
        testID="viewer-flight"
        style={{
          position: "absolute",
          left: fit.x,
          top: fit.y,
          width: fit.width,
          height: fit.height,
          overflow: "hidden",
          transform: [
            { translateX: tween(m.translateX, 0) },
            { translateY: tween(m.translateY, 0) },
            { scaleX: clipX },
            { scaleY: clipY },
          ],
        }}
      >
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            { transform: [{ scaleX: Animated.divide(picture, clipX) }, { scaleY: Animated.divide(picture, clipY) }] },
          ]}
        >
          {[thumb, sharp].map((uri, k) =>
            uri ? (
              <Image
                key={k}
                accessible={false}
                source={{ uri }}
                contentFit="cover"
                style={StyleSheet.absoluteFill}
                // The sharp copy fades in over the thumbnail when it is not decoded yet.
                transition={k ? SHARPEN_MS : 0}
                {...(k ? SHARP : IN_MEMORY)}
                accessibilityIgnoresInvertColors
              />
            ) : null,
          )}
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

// The grid and hero keep their pictures decoded in memory: reading that copy draws the first frame at once, where
// expo-image's default ("disk") decodes the file again in the background and the page shows nothing until it lands.
const IN_MEMORY = { cachePolicy: "memory-disk" } as const;
// Kept at full size: a pinch zooms into its pixels, and downscaling would cost the main thread a resize.
const SHARP = { ...IN_MEMORY, allowDownscaling: false } as const;
const FILMSTRIP = 3;
const TOGGLE_ACTION = "toggleControls";
const THUMB_GAP = 4;
const FADE_MS = 150;
const SHARPEN_MS = 120;
/** Black space between photos while paging, as in Photos. */
const PAGE_GAP = 16;
/** About 0.4 s with no visible bounce (damping ratio about 1): the open and close flights. */
const FLIGHT = { stiffness: 260, damping: 32, mass: 1, useNativeDriver: true } as const;

type Flight = ZoomTile & { id: string };

/** Full screen, black in every appearance: swipe between photos, pinch to zoom, glass controls, a filmstrip, the toolbar. */
export function ViewerScreen({ route }: { route: { params: RootParams["Viewer"] } }) {
  const { ids, index: start } = route.params;
  const { t } = useTranslation();
  const app = useApp();
  const nav = useNav();
  const focused = useIsFocused();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // Only the viewer turns to landscape; the rest of the app stays portrait.
  useEffect(() => {
    void ScreenOrientation.unlockAsync();
    return () => void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
  }, []);
  const first = Math.min(start, ids.length - 1);
  const [index, setIndex] = useState(first);
  const indexRef = useRef(index);
  indexRef.current = index;
  // Per viewer, not remembered: a new viewer opens with the controls shown.
  const [chrome, setChrome] = useState(true);
  const reduceMotion = useReduceMotion();
  const shown = chrome && focused;
  // Opened from a photo grid, the photo grows out of its tile and flies back into it on close; from anywhere
  // else the navigator's fade plays (Root.tsx picks "none" only when a grid is opening).
  const [origin] = useState(() => zoomOriginFor(ids[first]));
  const liveOrigin = () => (origin && zoomOriginLive(origin) ? origin : null);
  const flightTo = (photoId: string): Flight | null => {
    const tile = liveOrigin()?.frameOf(photoId);
    return tile ? { ...tile, id: photoId } : null;
  };
  const [flight, setFlight] = useState<Flight | null>(() => (reduceMotionNow() ? null : flightTo(ids[first])));
  /** 0 on the tile, 1 at the full-screen frame; also fades the backdrop and the controls. */
  const progress = useRef(new Animated.Value(flight ? 0 : 1)).current;
  // Reduce Motion, or a tile out of view: the whole viewer crossfades instead.
  const appear = useRef(new Animated.Value(origin && !flight ? 0 : 1)).current;
  useEffect(() => {
    const o = origin;
    if (!o) return;
    if (flight)
      Animated.spring(progress, { ...FLIGHT, toValue: 1 }).start(({ finished }) => finished && setFlight(null));
    else Animated.timing(appear, { toValue: 1, duration: FADE_MS, useNativeDriver: true }).start();
    return () => {
      if (zoomOriginLive(o)) o.hide(null);
      endZoom(o);
    };
    // Mount only: the open plays once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const chromeFade = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reduceMotion) chromeFade.setValue(shown ? 1 : 0);
    else Animated.timing(chromeFade, { toValue: shown ? 1 : 0, duration: FADE_MS, useNativeDriver: true }).start();
  }, [shown, reduceMotion, chromeFade]);
  // Controls hidden by zooming in come back when the zoom ends; a tap in between makes the choice the person's.
  const hidByZoom = useRef(false);
  const chromeRef = useRef(chrome);
  chromeRef.current = chrome;
  const toggleChrome = useCallback(() => {
    hidByZoom.current = false;
    setChrome((c) => !c);
  }, []);
  const [info, setInfo] = useState<{
    name: string;
    scientificName: string;
    date: string | null;
    sensitive: boolean;
  } | null>(null);
  const [full, setFull] = useState<Record<string, FullState>>({});
  const [fullUris, setFullUris] = useState<Record<string, string>>({});
  const list = useRef<FlatList<string>>(null);
  const id = ids[index] ?? ids[0];
  // The grid underneath follows the paging, its tile for this photo hidden, so a close lands on a scrolled-in tile.
  useEffect(() => {
    const o = origin && zoomOriginLive(origin) ? origin : null;
    o?.hide(id);
    o?.reveal(id);
  }, [origin, id]);
  // A species' reference photo (not the person's): nothing of theirs to show under Info.
  const isReference = id.startsWith("ref~");
  const { data: videos } = useLocal((db) => videoIdsAmong(db, ids), [ids]);
  // Every photo's shape, so the open flight and each page are drawn at it from the first frame.
  const { data: aspects } = useLocal((db) => aspectsAmong(db, ids), [ids]);
  // A fold, unfold or rotation changes the window width: keep the same photo in view (F-3).
  // shortcut: reads the window width directly; swap for useSizeClass when the Wave 2 hook lands.
  // Layout effect, so the pager jumps before the first resized frame is drawn instead of sliding from a neighbour.
  const lastWidth = useRef(width);
  const resizedAt = useRef(0);
  useLayoutEffect(() => {
    if (lastWidth.current === width) return;
    lastWidth.current = width;
    resizedAt.current = Date.now();
    list.current?.scrollToIndex({ index: indexRef.current, animated: false });
  }, [width]);
  // While the Info sheet is up the photo moves above it.
  const lift = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(lift, { toValue: focused ? 0 : -height * 0.2, duration: 250, useNativeDriver: true }).start();
  }, [focused, height, lift]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const cap = await captureByPhoto(app.db, id);
      const sp = cap ? await getSpecies(app.db, cap.scientificName) : null;
      if (!alive || !cap) return setInfo(null);
      const when = cap.takenAt ? [dateText(t, cap.takenAt), timeText(cap.takenAt)].filter(Boolean).join(", ") : null;
      setInfo({
        name: sp?.commonName ?? cap.scientificName,
        scientificName: cap.scientificName,
        date: when,
        sensitive: app.isSensitive(cap.scientificName, !!sp?.sensitive),
      });
    })();
    return () => {
      alive = false;
    };
  }, [app, id, t]);

  const onViewable = useRef(({ viewableItems }: { viewableItems: { index?: number | null }[] }) => {
    const first = viewableItems[0];
    // Mid-rotation the old offset at the new width points at a neighbour: keep the photo that was open.
    if (Date.now() - resizedAt.current < 500) return;
    if (first?.index != null) setIndex(first.index);
  }).current;

  const viewFull = useCallback(async () => {
    setFull((s) => ({ ...s, [id]: "loading" }));
    const res = await app.media.full(id);
    if (res.ok) {
      setFullUris((u) => ({ ...u, [id]: res.path }));
      setFull((s) => ({ ...s, [id]: "done" }));
    } else setFull((s) => ({ ...s, [id]: res.reason }));
  }, [app.media, id]);

  const share = () =>
    info?.sensitive ? nav.navigate("ShareSensitive", { photoId: id }) : void shareDisplayCopy(app, id);
  const state = full[id] ?? "idle";
  // The one photo menu, with the desktop's item names. Info is also a bottom button (on Android the alert shows two choices, so it is last).
  const more = () =>
    showActions(info?.name ?? t("viewer.photoLabel"), t("common.cancel"), [
      ...(info
        ? [
            {
              label: t("viewer.openSpecies"),
              onPress: () => nav.navigate("Species", { scientificName: info.scientificName }),
            },
            {
              label: t("viewer.compare"),
              onPress: () =>
                nav.navigate("Compare", {
                  photo: { photoId: id },
                  options: [{ scientificName: info.scientificName }],
                  selected: info.scientificName,
                  confirm: false,
                }),
            },
          ]
        : []),
      ...(state === "done" || !app.api
        ? []
        : [
            {
              label: t(state === "loading" ? "viewer.gettingFull" : "viewer.fullSize"),
              onPress: () => void viewFull(),
            },
          ]),
      ...(isReference ? [] : [{ label: t("viewer.info"), onPress: () => nav.navigate("PhotoInfo", { photoId: id }) }]),
    ]);

  // Drag down to close, as in Photos: the photo follows the finger and shrinks while the backdrop fades.
  // Zoomed in, the drag pans the photo instead; two fingers are always a pinch.
  const [zoomedId, setZoomedId] = useState<string | null>(null);
  const onZoom = useCallback((p: string, z: boolean) => setZoomedId((cur) => (z ? p : cur === p ? null : cur)), []);
  const zoomed = zoomedId === id;
  useEffect(() => {
    if (zoomed && chromeRef.current) {
      hidByZoom.current = true;
      setChrome(false);
    } else if (!zoomed && hidByZoom.current) {
      hidByZoom.current = false;
      setChrome(true);
    }
  }, [zoomed]);
  const drag = useRef(new Animated.ValueXY()).current;
  // The finger drives these natively (Animated.event below), so the drag never waits on JS.
  const fade = drag.y.interpolate({ inputRange: [0, height / 2], outputRange: [1, 0], extrapolate: "clamp" });
  const shrink = drag.y.interpolate({ inputRange: [0, height / 2], outputRange: [1, MIN_SCALE], extrapolate: "clamp" });
  // Upward drags only nudge the photo, with resistance.
  const dragY = drag.y.interpolate({ inputRange: [-3, 0, 1], outputRange: [-1, 0, 1] });
  const dragTransform = [{ translateX: drag.x }, { translateY: dragY }, { scale: shrink }];
  const closing = useRef(false);
  /** The close button, the screen reader's escape, Android's back and a drag down all land here. */
  const close = (vx = 0, vy = 0) => {
    if (closing.current) return;
    closing.current = true;
    const o = liveOrigin();
    if (!o) return nav.goBack();
    const done = () => {
      o.hide(null);
      nav.goBack();
      o.focus?.(id);
    };
    if (!reduceMotion) {
      o.reveal(id);
      const to = flightTo(id);
      if (to) {
        setFlight(to);
        // The release velocity carries into the flight, as Photos does.
        Animated.spring(drag, { ...FLIGHT, toValue: { x: 0, y: 0 }, velocity: { x: vx, y: vy } }).start();
        Animated.spring(progress, { ...FLIGHT, toValue: 0 }).start(done);
        return;
      }
    }
    Animated.timing(appear, { toValue: 0, duration: FADE_MS, useNativeDriver: true }).start(done);
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!focused || !origin) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => (closeRef.current(), true));
    return () => sub.remove();
  }, [focused, origin]);
  const onDrag = useRef(
    Animated.event([{ nativeEvent: { handlerData: { translationX: drag.x, translationY: drag.y } } }], {
      useNativeDriver: true,
    }),
  ).current;
  const pan = usePanGesture({
    enabled: zoomedId !== id,
    maxPointers: 1,
    activeOffsetY: [-24, 24],
    failOffsetX: [-16, 16],
    useAnimated: true,
    onUpdate: onDrag,
    onDeactivate: (e) => {
      if (!e.canceled && shouldDismiss(e.translationY, e.velocityY, height)) {
        if (liveOrigin()) return close(e.velocityX, e.velocityY);
        closing.current = true;
        Animated.timing(drag, {
          toValue: { x: e.translationX, y: height },
          duration: 180,
          useNativeDriver: true,
        }).start(() => nav.goBack());
        return;
      }
      Animated.spring(drag, { toValue: { x: 0, y: 0 }, useNativeDriver: true, bounciness: 4 }).start();
      if (!e.canceled && e.translationY < -INFO_DISTANCE && !isReference) nav.navigate("PhotoInfo", { photoId: id });
    },
  });

  // Every thumbnail is a full touch target, so narrow windows show fewer neighbours instead of squeezing them.
  const thumb = MIN_TOUCH[Platform.OS === "ios" ? "ios" : "android"];
  const side = filmstripSide(width, thumb, THUMB_GAP, FILMSTRIP);
  // No filmstrip for a lone photo, or sideways, where its row would sit across the middle of the photo.
  const near = (ids.length < 2 || width > height ? [] : ids)
    .slice(Math.max(0, index - side), index + side + 1)
    .map((p, k) => ({ id: p, at: Math.max(0, index - side) + k }));
  const page = width + PAGE_GAP;

  const label = (n: string | null) =>
    [info?.name, info?.date, t("viewer.position", { n: index + 1, total: ids.length })].filter(Boolean).join(". ") ||
    (n ?? t("viewer.photoLabel"));

  return (
    // A transparent modal, so the page underneath shows through as the backdrop fades.
    <Animated.View style={{ flex: 1, opacity: appear }} accessibilityViewIsModal onAccessibilityEscape={() => close()}>
      <StatusBar
        style="light"
        hidden={!shown}
        animated={!reduceMotion}
        hideTransitionAnimation={reduceMotion ? "none" : "fade"}
      />
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: BACKDROP, opacity: Animated.multiply(fade, progress) }]}
      />
      <GestureDetector gesture={pan}>
        <Animated.View style={{ flex: 1, transform: [{ translateY: lift }] }}>
          {/* Hidden, not unmounted, while a flight shows the photo, so the page is decoded when it lands. */}
          <Animated.View style={{ flex: 1, opacity: flight ? 0 : 1, transform: dragTransform }}>
            <FlatList
              ref={list}
              testID="viewer-pager"
              data={ids}
              horizontal
              // Pages are a gap wider than the window, so paging shows a black seam between photos.
              snapToInterval={page}
              snapToAlignment="start"
              decelerationRate="fast"
              disableIntervalMomentum
              initialScrollIndex={first}
              keyExtractor={(p) => p}
              getItemLayout={(_, i) => ({ length: page, offset: page * i, index: i })}
              onViewableItemsChanged={onViewable}
              viewabilityConfig={{ itemVisiblePercentThreshold: 60 }}
              windowSize={3}
              initialNumToRender={1}
              maxToRenderPerBatch={2}
              showsHorizontalScrollIndicator={false}
              renderItem={({ item }) => (
                <View style={{ width: page, height }}>
                  {videos?.has(item) ? (
                    <VideoPage id={item} width={width} height={height} label={label(null)} active={item === id} />
                  ) : (
                    <ViewerPage
                      id={item}
                      width={width}
                      height={height}
                      fullUri={fullUris[item]}
                      label={label(null)}
                      onTap={toggleChrome}
                      tapLabel={t(chrome ? "viewer.hideControls" : "viewer.showControls")}
                      onZoom={onZoom}
                      knownAspect={aspects?.[item]}
                    />
                  )}
                </View>
              )}
            />
          </Animated.View>
        </Animated.View>
      </GestureDetector>
      {flight ? (
        <FlightLayer
          flight={{ ...flight, aspect: aspects?.[flight.id] ?? flight.aspect }}
          width={width}
          height={height}
          progress={progress}
          drag={{ transform: dragTransform }}
        />
      ) : null}

      <Animated.View
        pointerEvents={shown ? "box-none" : "none"}
        accessibilityElementsHidden={!shown}
        importantForAccessibility={shown ? "auto" : "no-hide-descendants"}
        style={[StyleSheet.absoluteFill, { opacity: Animated.multiply(Animated.multiply(fade, chromeFade), progress) }]}
      >
        <View
          pointerEvents="box-none"
          style={{
            position: "absolute",
            top: insets.top + 6,
            left: 16,
            right: 16,
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
          }}
        >
          <RoundButton icon="close" label={t("common.close")} onPress={() => close()} onPhoto />
          <View style={{ flex: 1, alignItems: "center" }} accessible accessibilityRole="header">
            {info ? (
              <>
                <Text numberOfLines={1} style={{ color: ON_BACKDROP, fontSize: type.callout.size, fontWeight: "700" }}>
                  {info.name}
                </Text>
                {info.date ? (
                  <Text numberOfLines={1} style={{ color: ON_BACKDROP, opacity: 0.75, fontSize: type.footnote.size }}>
                    {info.date}
                  </Text>
                ) : null}
              </>
            ) : null}
          </View>
          <RoundButton icon="more" label={t("common.more")} onPress={more} onPhoto />
        </View>

        <View
          pointerEvents="box-none"
          style={{ position: "absolute", left: 0, right: 0, bottom: Math.max(insets.bottom, 12) + 70 }}
        >
          {state === "offline" ? <Text style={noteStyle}>{t("viewer.fullOffline")}</Text> : null}
          {state === "unavailable" ? <Text style={noteStyle}>{t("viewer.fullUnavailable")}</Text> : null}
          <View style={{ flexDirection: "row", justifyContent: "center", alignItems: "center", gap: THUMB_GAP }}>
            {near.map((n) => (
              <View
                key={n.id}
                style={{
                  width: thumb,
                  height: thumb,
                  borderRadius: n.at === index ? 6 : 3,
                  overflow: "hidden",
                  borderWidth: n.at === index ? 2 : 0,
                  borderColor: ON_BACKDROP,
                  opacity: n.at === index ? 1 : 0.85,
                }}
              >
                <CachedTile
                  photoId={n.id}
                  size={thumb}
                  width={thumb}
                  label={t("viewer.goTo", { n: n.at + 1 })}
                  onPress={() => list.current?.scrollToIndex({ index: n.at, animated: true })}
                />
              </View>
            ))}
          </View>
        </View>

        <View
          style={{
            position: "absolute",
            left: 16,
            right: 16,
            bottom: Math.max(insets.bottom, 12),
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <RoundButton icon="share" label={t("viewer.share")} size={52} onPress={share} onPhoto />
          {isReference ? null : (
            <RoundButton
              icon="info"
              label={t("viewer.info")}
              size={52}
              onPress={() => nav.navigate("PhotoInfo", { photoId: id })}
              onPhoto
            />
          )}
        </View>
      </Animated.View>
    </Animated.View>
  );
}

const noteStyle = {
  color: ON_BACKDROP,
  fontSize: type.footnote.size,
  textAlign: "center",
  paddingBottom: 10,
  paddingHorizontal: 20,
} as const;
