import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { useAccountState, type MenuEntry } from "../navigation/useHeader";
import { useNav } from "../navigation/types";
import { ON_BACKDROP, ON_BACKDROP_MUTED, TITLE_SCRIM, spacing, type } from "../theme/theme";
import { useTheme } from "../theme/useTheme";
import { Glass, Icon, RoundButton } from "../ui";

export interface GalleryHeaderHandle {
  /** The dates of the rows in view, shown under the title once the grid is scrolled. */
  setRange: (text: string | null) => void;
}

interface Props {
  title: string;
  /** The count or the search status. */
  subtitle: string | null;
  /** Show the dates in view instead of the subtitle. */
  showRange: boolean;
  /** Hidden on a scroll down, back on a scroll up (kept while searching). */
  shown: boolean;
  /** Photos behind the title: white text on a scrim; otherwise the page's own ink. */
  onPhotos: boolean;
  searching: boolean;
  query: string;
  onQuery: (text: string) => void;
  onSearch: (open: boolean) => void;
  /** Under the search field: how the search was read. */
  below?: ReactNode;
  filtersOn: number;
  onFilters: () => void;
  viewMenu: MenuEntry[];
  /** Height from the top of the screen, so the grid can start below it. */
  onHeight: (h: number) => void;
}

/** The Gallery's title over its photos, as in Photos: large title, a line under it, round glass buttons. */
export const GalleryHeader = forwardRef<GalleryHeaderHandle, Props>(function GalleryHeader(p, ref) {
  const { t } = useTranslation();
  const nav = useNav();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const account = useAccountState();
  const [range, setRange] = useState<string | null>(null);
  useImperativeHandle(ref, () => ({ setRange }), []);

  const visible = p.shown || p.searching;
  const anim = useRef(new Animated.Value(1)).current;
  const reduceMotion = useRef(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then((v) => (reduceMotion.current = v));
  }, []);
  useEffect(() => {
    Animated.timing(anim, { toValue: visible ? 1 : 0, duration: 220, useNativeDriver: true }).start();
  }, [visible, anim]);

  const ink = p.onPhotos ? ON_BACKDROP : colors.ink;
  const quiet = p.onPhotos ? ON_BACKDROP_MUTED : colors.muted;
  const line = p.showRange && range ? range : p.subtitle;

  return (
    <View pointerEvents="box-none" style={{ position: "absolute", top: 0, left: 0, right: 0 }}>
      {p.onPhotos ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: insets.top + 96,
            backgroundImage: TITLE_SCRIM,
          }}
        />
      ) : null}
      <Animated.View
        pointerEvents={visible ? "box-none" : "none"}
        onLayout={(e) => p.onHeight(e.nativeEvent.layout.height)}
        style={{
          paddingTop: insets.top,
          paddingHorizontal: spacing.page,
          paddingBottom: 8,
          gap: 10,
          opacity: anim,
          transform: reduceMotion.current
            ? []
            : [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [-24, 0] }) }],
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Text
              accessibilityRole="header"
              numberOfLines={1}
              adjustsFontSizeToFit
              style={{ color: ink, fontSize: type["large-title"].size, fontWeight: "700" }}
            >
              {p.title}
            </Text>
            {line ? (
              <Text numberOfLines={2} style={{ color: quiet, fontSize: type.subheadline.size, fontWeight: "600" }}>
                {line}
              </Text>
            ) : null}
          </View>
          {p.searching ? null : (
            <RoundButton
              icon="search"
              label={t("gallery.search")}
              onPhoto={p.onPhotos}
              onPress={() => p.onSearch(true)}
            />
          )}
          <RoundButton
            icon="filter"
            label={p.filtersOn ? t("collection.filtersOn", { n: p.filtersOn }) : t("collection.filters")}
            badge={p.filtersOn ? String(p.filtersOn) : undefined}
            onPhoto={p.onPhotos}
            onPress={p.onFilters}
          />
          <RoundButton icon="view" label={t("collection.view")} onPhoto={p.onPhotos} menu={p.viewMenu} />
          <RoundButton
            icon="account"
            label={account.label}
            badge={account.badge}
            badgeAlert
            onPhoto={p.onPhotos}
            onPress={() => nav.navigate("YourLifer")}
          />
        </View>
        {p.searching ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Glass
              onPhoto={p.onPhotos}
              style={{
                flex: 1,
                height: 44,
                borderRadius: 22,
                overflow: "hidden",
                flexDirection: "row",
                alignItems: "center",
                paddingHorizontal: 14,
                gap: 8,
              }}
            >
              <Icon name="search" size={17} color={quiet} />
              <TextInput
                autoFocus
                value={p.query}
                onChangeText={p.onQuery}
                placeholder={t("gallery.searchPlaceholder")}
                placeholderTextColor={quiet}
                accessibilityLabel={t("gallery.search")}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
                style={{ flex: 1, height: 44, color: ink, fontSize: type.body.size }}
              />
            </Glass>
            <RoundButton
              icon="close"
              label={t("common.cancel")}
              onPhoto={p.onPhotos}
              onPress={() => {
                p.onQuery("");
                p.onSearch(false);
              }}
            />
          </View>
        ) : null}
        {p.below}
      </Animated.View>
    </View>
  );
});
