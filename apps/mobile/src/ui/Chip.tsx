import { Platform, Text, View } from "react-native";
import { MIN_TOUCH, radius, type } from "../theme/theme";
import { useTheme } from "../theme/useTheme";
import { Icon } from "./Icon";
import { Tap } from "./Tap";

type Props =
  | {
      label: string;
      /** Spoken name of the remove action ("Remove filter: golden ratio"). */
      removeLabel: string;
      onRemove: () => void;
    }
  | {
      label: string;
      /** A toggle, like the desktop's filter pills: filled while on. */
      selected: boolean;
      /** A quieter figure after the label ("34%"). */
      detail?: string;
      onPress: () => void;
    };

/** A removable token, or a toggle pill. Long text wraps onto more lines instead of being cut off. */
export function Chip(props: Props) {
  const { colors } = useTheme();
  const toggle = "selected" in props;
  const on = toggle && props.selected;
  return (
    <Tap
      label={toggle ? [props.label, props.detail].filter(Boolean).join(", ") : props.removeLabel}
      onPress={toggle ? props.onPress : props.onRemove}
      selected={toggle ? props.selected : undefined}
      style={{ flexShrink: 1 }}
    >
      <View
        style={{
          minHeight: MIN_TOUCH[Platform.OS === "ios" ? "ios" : "android"],
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingLeft: 14,
          paddingRight: toggle ? 14 : 12,
          paddingVertical: 6,
          borderRadius: radius.control,
          backgroundColor: on ? colors.accent : colors.fill,
        }}
      >
        <Text
          style={{
            flexShrink: 1,
            color: on ? colors["accent-fg"] : colors.ink,
            fontSize: type.subheadline.size,
            fontWeight: on ? "600" : "400",
          }}
        >
          {props.label}
          {toggle && props.detail ? (
            <Text style={{ fontWeight: "400", opacity: 0.75 }}>{`  ${props.detail}`}</Text>
          ) : null}
        </Text>
        {toggle ? null : <Icon name="close" size={13} color={colors.muted} weight="semibold" />}
      </View>
    </Tap>
  );
}
