import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ComponentRef } from "react";
import { Animated, PanResponder, Text, View } from "react-native";
import { type } from "../theme/theme";
import { useTheme } from "../theme/useTheme";
import { Glass } from "../ui/Glass";

export interface ScrubberHandle {
  /** Moves the handle to follow the list (0 top, 1 bottom) and shows it for a moment. */
  follow(fraction: number): void;
}

interface Props {
  label: string;
  /** The month at a point of the list. */
  bubble: (fraction: number) => string;
  onScrub: (fraction: number) => void;
  /** Steps the list a month at a time for assistive technology. */
  onStep: (direction: 1 | -1) => void;
}

const PILL = 34;
/** The handle's width while the list scrolls; the date shows only while it is dragged. */
const HANDLE = 6;
/** How long the handle stays after scrolling stops, as in Photos. */
const LINGER_MS = 1200;
/** Small scrolls (a settle, a pinch's re-anchor) do not bring the date up. */
const MOVE = 0.002;

/**
 * The scrubber down the right edge, as in Photos: a slim glass handle that shows while the list scrolls and fades
 * when it stops; dragging it opens the date pill and jumps through months. VoiceOver swipes up or down to step a month.
 */
export const Scrubber = forwardRef<ScrubberHandle, Props>(function Scrubber({ label, bubble, onScrub, onStep }, ref) {
  const { colors } = useTheme();
  const [text, setText] = useState("");
  const [shown, setShown] = useState(false);
  const [dragging, setDragging] = useState(false);
  const opacity = useRef(new Animated.Value(0)).current;
  const y = useRef(new Animated.Value(0)).current;
  const height = useRef(1);
  const strip = useRef<ComponentRef<typeof View>>(null);
  const top = useRef(0);
  const at = useRef({
    fraction: 0,
    dragging: false,
    shown: false,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
  });
  useEffect(() => {
    const state = at.current;
    return () => clearTimeout(state.timer);
  }, []);

  const place = (f: number) => {
    at.current.fraction = f;
    y.setValue(f * Math.max(0, height.current - PILL));
    const next = bubble(f);
    setText((was) => (was === next ? was : next));
  };
  const show = () => {
    clearTimeout(at.current.timer);
    if (!at.current.shown) {
      at.current.shown = true;
      setShown(true);
      Animated.timing(opacity, { toValue: 1, duration: 150, useNativeDriver: true }).start();
    }
    if (!at.current.dragging) at.current.timer = setTimeout(hide, LINGER_MS);
  };
  const hide = () => {
    Animated.timing(opacity, { toValue: 0, duration: 300, useNativeDriver: true }).start(({ finished }) => {
      if (!finished) return;
      at.current.shown = false;
      setShown(false);
    });
  };
  useImperativeHandle(ref, () => ({
    follow: (f) => {
      if (at.current.dragging) return;
      const moved = Math.abs(f - at.current.fraction) > MOVE;
      place(Math.max(0, Math.min(1, f)));
      if (moved) show();
    },
  }));

  // From the page, not the touched view: a touch on the pill itself measures from the pill.
  const drag = (pageY: number) => {
    const f = Math.max(0, Math.min(1, (pageY - top.current - PILL / 2) / Math.max(1, height.current - PILL)));
    place(f);
    onScrub(f);
  };
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        at.current.dragging = true;
        setDragging(true);
        show();
        drag(e.nativeEvent.pageY);
      },
      onPanResponderMove: (e) => drag(e.nativeEvent.pageY),
      onPanResponderRelease: () => {
        at.current.dragging = false;
        setDragging(false);
        show();
      },
      onPanResponderTerminate: () => {
        at.current.dragging = false;
        setDragging(false);
        show();
      },
    }),
  ).current;

  return (
    <View
      ref={strip}
      // Only grabbable while showing, so the edge of the grid stays the grid's own.
      pointerEvents={shown ? "auto" : "none"}
      {...pan.panHandlers}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => onStep(e.nativeEvent.actionName === "increment" ? 1 : -1)}
      onLayout={(e) => {
        height.current = Math.max(1, e.nativeEvent.layout.height);
        strip.current?.measureInWindow((_x, wy) => (top.current = wy));
        place(at.current.fraction);
      }}
      // The grab strip is the right edge; the pill reaches out to its left.
      style={{ position: "absolute", right: 0, top: 8, bottom: 8, width: 44 }}
    >
      <Animated.View
        pointerEvents="none"
        style={{
          position: "absolute",
          right: 8,
          top: 0,
          width: 240,
          alignItems: "flex-end",
          opacity,
          transform: [{ translateY: y }],
        }}
      >
        <Glass
          style={{
            height: PILL,
            borderRadius: PILL / 2,
            width: dragging ? undefined : HANDLE,
            paddingHorizontal: dragging ? 12 : 0,
            justifyContent: "center",
            overflow: "hidden",
          }}
        >
          {dragging ? (
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.4}
              style={{ color: colors.ink, fontSize: type.footnote.size, fontWeight: "600" }}
            >
              {text}
            </Text>
          ) : null}
        </Glass>
      </Animated.View>
    </View>
  );
});
