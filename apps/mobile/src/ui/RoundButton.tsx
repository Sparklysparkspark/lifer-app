import { Text, View } from "react-native";
import { MenuView, type MenuAction } from "@expo/ui/community/menu";
import type { MenuEntry } from "../navigation/useHeader";
import { ON_BACKDROP, type } from "../theme/theme";
import { useTheme } from "../theme/useTheme";
import { Glass } from "./Glass";
import { Icon, ICONS, type IconName } from "./Icon";
import { Spinner } from "./Spinner";
import { Tap } from "./Tap";

interface Props {
  icon: IconName;
  label: string;
  onPress?: () => void;
  size?: number;
  /** Over a photo: dark glass and white symbol. */
  onPhoto?: boolean;
  disabled?: boolean;
  /** A small count or mark on the corner: sage for information, red (badgeAlert) when it asks for action. */
  badge?: string;
  badgeAlert?: boolean;
  /** A small spinner in place of the symbol while something runs on its own (a sync). */
  busy?: boolean;
  /** Opens the platform's own menu (SwiftUI on iOS, Material on Android) instead of calling onPress. */
  menu?: MenuEntry[];
}

/** Menu entries as Expo UI menu actions, ids by path so a press finds its entry. */
function toActions(es: MenuEntry[], path: string, calls: Map<string, () => void>): MenuAction[] {
  return es.map((e, k) => {
    const id = `${path}.${k}`;
    const image = e.icon ? (ICONS[e.icon].ios as never) : undefined;
    if (e.type === "submenu")
      return { id, title: e.label, image, displayInline: e.inline, subactions: toActions(e.items, id, calls) };
    calls.set(id, e.onPress);
    return {
      id,
      title: e.label,
      image,
      state: e.checked === undefined ? undefined : e.checked ? "on" : "off",
      attributes: { destructive: e.destructive, disabled: e.disabled },
    };
  });
}

/** A round glass button: the platform's bar button look for our own chrome (viewer, species page, Gallery). */
export function RoundButton({
  icon,
  label,
  onPress,
  size = 44,
  onPhoto,
  disabled,
  badge,
  badgeAlert,
  busy,
  menu,
}: Props) {
  const { colors } = useTheme();
  const face = (
    <View>
      <Glass
        interactive
        onPhoto={onPhoto}
        style={{ width: size, height: size, borderRadius: size / 2, overflow: "hidden" }}
      >
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          {busy ? (
            <Spinner small label={label} color={onPhoto ? ON_BACKDROP : colors.ink} />
          ) : (
            <Icon name={icon} size={Math.round(size * 0.42)} color={onPhoto ? ON_BACKDROP : colors.ink} />
          )}
        </View>
      </Glass>
      {badge ? (
        <View
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            minWidth: 18,
            height: 18,
            borderRadius: 9,
            paddingHorizontal: 5,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: badgeAlert ? colors.danger : colors.accent,
          }}
        >
          <Text
            style={{
              color: badgeAlert ? ON_BACKDROP : colors["accent-fg"],
              fontSize: type.micro.size,
              fontWeight: "700",
            }}
          >
            {badge}
          </Text>
        </View>
      ) : null}
    </View>
  );
  if (menu) {
    const calls = new Map<string, () => void>();
    const actions = toActions(menu, "m", calls);
    return (
      <MenuView
        actions={actions}
        onPressAction={(e) => calls.get(e.nativeEvent.event)?.()}
        style={{ width: size, height: size }}
      >
        <View accessible accessibilityRole="button" accessibilityLabel={label}>
          {face}
        </View>
      </MenuView>
    );
  }
  return (
    <Tap label={label} onPress={onPress} disabled={disabled}>
      {face}
    </Tap>
  );
}

/** Round buttons side by side in one capsule, as iOS 26 groups adjacent bar buttons. */
export function RoundCapsule({
  items,
  onPhoto,
  size = 44,
}: {
  items: { icon: IconName; label: string; onPress: () => void; active?: boolean }[];
  onPhoto?: boolean;
  size?: number;
}) {
  const { colors } = useTheme();
  return (
    <Glass onPhoto={onPhoto} style={{ height: size, borderRadius: size / 2, overflow: "hidden", flexDirection: "row" }}>
      {items.map((i) => (
        <Tap
          key={i.label}
          label={i.label}
          onPress={i.onPress}
          role={i.active === undefined ? "button" : "switch"}
          checked={i.active}
        >
          <View style={{ width: size + 2, height: size, alignItems: "center", justifyContent: "center" }}>
            <Icon
              name={i.icon}
              size={Math.round(size * 0.42)}
              color={onPhoto ? ON_BACKDROP : i.active ? colors.link : colors.ink}
            />
          </View>
        </Tap>
      ))}
    </Glass>
  );
}
