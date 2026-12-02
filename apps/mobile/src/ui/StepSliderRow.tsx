import { useEffect, useRef, useState } from "react";
import { Platform, Text, View } from "react-native";
import { Host as SwiftHost, Slider as SwiftSlider } from "@expo/ui/swift-ui";
import { Host as ComposeHost, Slider as ComposeSlider } from "@expo/ui/jetpack-compose";
import { MIN_TOUCH, spacing, type } from "../theme/theme";
import { useTheme } from "../theme/useTheme";

interface Props<T> {
  label: string;
  /** The choices, smallest first; the slider snaps to them. */
  steps: readonly T[];
  value: T;
  /** How a choice reads, under the label and to VoiceOver. */
  format: (v: T) => string;
  /** Called once the person lets go, not on every step they drag past. */
  onChange: (value: T) => void;
  /** Set by InsetGroup. */
  separator?: boolean;
}

/** A label, the current choice, and a native slider snapping to a fixed set of steps, as a row of an InsetGroup. */
export function StepSliderRow<T>({ label, steps, value, format, onChange, separator }: Props<T>) {
  const { colors } = useTheme();
  const saved = Math.max(0, steps.indexOf(value));
  const [index, setIndexState] = useState(saved);
  // The release callback can close over an older render, so it reads the latest position from here.
  const latest = useRef(saved);
  const setIndex = (i: number) => {
    latest.current = i;
    setIndexState(i);
  };
  useEffect(() => {
    latest.current = saved;
    setIndexState(saved);
  }, [saved]);
  const commit = (i: number) => {
    const next = steps[Math.round(i)];
    if (next !== undefined && next !== value) onChange(next);
  };
  const max = steps.length - 1;
  const move = (i: number) => {
    const clamped = Math.max(0, Math.min(max, i));
    setIndex(clamped);
    commit(clamped);
  };

  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text: format(steps[Math.round(index)]) }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => move(Math.round(index) + (e.nativeEvent.actionName === "increment" ? 1 : -1))}
      style={{
        minHeight: Math.max(52, MIN_TOUCH[Platform.OS === "ios" ? "ios" : "android"]),
        paddingHorizontal: spacing.item,
        paddingVertical: 10,
        gap: 6,
      }}
    >
      {separator ? (
        <View
          style={{ position: "absolute", top: 0, right: 0, left: spacing.item, height: 1, backgroundColor: colors.sep }}
        />
      ) : null}
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
        <Text style={{ color: colors.ink, fontSize: type.body.size, flexShrink: 1 }}>{label}</Text>
        <Text style={{ color: colors.muted, fontSize: type.body.size }}>{format(steps[Math.round(index)])}</Text>
      </View>
      {Platform.OS === "ios" ? (
        <SwiftHost matchContents={{ vertical: true }} style={{ minHeight: 32 }}>
          <SwiftSlider
            value={index}
            min={0}
            max={max}
            step={1}
            onValueChange={setIndex}
            onEditingChanged={(editing) => {
              if (!editing) commit(latest.current);
            }}
          />
        </SwiftHost>
      ) : (
        <ComposeHost matchContents={{ vertical: true }} style={{ minHeight: 40 }}>
          <ComposeSlider
            value={index}
            min={0}
            max={max}
            // Compose counts the stops between the ends.
            steps={Math.max(0, max - 1)}
            onValueChange={setIndex}
            onValueChangeFinished={() => commit(latest.current)}
            colors={{ thumbColor: colors.accent, activeTrackColor: colors.accent }}
          />
        </ComposeHost>
      )}
    </View>
  );
}
