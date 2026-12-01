import { useEffect, useRef, type ComponentRef } from "react";
import { AccessibilityInfo, Platform, View } from "react-native";
import { MIN_TOUCH } from "../theme/theme";
import { useTheme } from "../theme/useTheme";
import { CroppedImage } from "./CroppedImage";
import { Icon } from "./Icon";
import { Tap } from "./Tap";
import { BACKDROP, ON_BACKDROP } from "../theme/theme";
import type { Crop } from "../photos/crop";

interface Props {
  /** A local file path or URL; null shows a quiet placeholder while the copy is on its way. */
  uri: string | null;
  size: number;
  /** For tiles that keep their shape: the width, when it is not the size. */
  width?: number;
  label: string;
  onPress?: () => void;
  rounded?: boolean;
  /** The user's chosen crop, for a square tile; other shapes centre. */
  crop?: Crop | null;
  /** Very small tiles (12 or 16 across): no minimum size, a hairline gap, no touch target of their own. */
  dense?: boolean;
  /** A video: a play glyph in the corner. */
  video?: boolean;
  /** An empty slot: the viewer's photo is drawn over it, flying out of or into it. */
  hidden?: boolean;
  /** Corner glyphs, off while the grid is pinched. */
  badges?: boolean;
  /** Changes to a new non-zero number to move the screen reader here (back from the viewer). */
  focus?: number;
}

/** A photo tile. The whole tile is the target, never smaller than the minimum (MR1). */
export function PhotoTile({
  uri,
  size,
  width,
  label,
  onPress,
  rounded,
  crop,
  dense,
  video,
  hidden,
  badges = true,
  focus,
}: Props) {
  const { colors } = useTheme();
  const tap = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (focus && tap.current) AccessibilityInfo.sendAccessibilityEvent(tap.current, "focus");
  }, [focus]);
  const min = MIN_TOUCH[Platform.OS === "ios" ? "ios" : "android"];
  const w = dense ? (width ?? size) : Math.max(width ?? size, min);
  const h = dense ? size : Math.max(size, min);
  const body = (
    <View style={{ width: w, height: h, padding: dense ? 0.5 : 1 }}>
      <View
        style={{
          flex: 1,
          backgroundColor: colors.placeholder,
          borderRadius: rounded ? 10 : 0,
          overflow: "hidden",
          opacity: hidden ? 0 : 1,
        }}
      >
        {uri ? <CroppedImage uri={uri} crop={w === h ? crop : null} /> : null}
        {video && !dense && badges ? (
          <View
            style={{
              position: "absolute",
              right: 5,
              bottom: 5,
              shadowColor: BACKDROP,
              shadowOpacity: 0.5,
              shadowRadius: 2,
              shadowOffset: { width: 0, height: 0 },
            }}
          >
            <Icon name="play" size={14} color={ON_BACKDROP} weight="semibold" />
          </View>
        ) : null}
      </View>
    </View>
  );
  if (!onPress)
    return (
      <View accessible accessibilityRole="image" accessibilityLabel={label}>
        {body}
      </View>
    );
  return (
    <Tap ref={tap} label={label} role="imagebutton" onPress={onPress}>
      {body}
    </Tap>
  );
}
