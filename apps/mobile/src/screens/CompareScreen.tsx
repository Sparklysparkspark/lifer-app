// Compare with a species (the desktop's ImportCompareView on a phone): your photo above the species'
// reference photos, swiped through with their credit, one pinch zooming both. Chips switch species,
// with search first. From Identify, Confirm names the species; from the viewer it only compares.
import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, FlatList, Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Image } from "expo-image";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useApp, useLocal } from "../app/AppContext";
import { referenceId } from "../media/cache";
import { useDisplay } from "../photos/CachedTile";
import { useReferenceCredit, useReferenceGallery } from "../photos/reference";
import { matchSpecies } from "../search/species";
import { allSpecies } from "../store/marks";
import { getMeta, setMeta } from "../store/meta";
import { useNav, type RootParams } from "../navigation/types";
import { BACKDROP_GLASS, ON_BACKDROP, PHOTO_WASH, radius, spacing, type } from "../theme/theme";
import { useTheme } from "../theme/useTheme";
import { Button, Chip, Icon, InsetGroup, ListRow, Tap } from "../ui";
import { SEARCH_THUMB, SpeciesThumb } from "./parts/IdentifyParts";

const HINT_KEY = "compare.pinchHint";
const MAX_ZOOM = 5;

/** One pinch, drag and double tap shared by both photos, so the same detail lines up in each. */
function useSyncedZoom() {
  const scale = useRef(new Animated.Value(1)).current;
  const x = useRef(new Animated.Value(0)).current;
  const y = useRef(new Animated.Value(0)).current;
  const base = useRef({ s: 1, x: 0, y: 0 });
  const [zoomed, setZoomed] = useState(false);
  const [pinched, setPinched] = useState(false);
  const reset = () => {
    base.current = { s: 1, x: 0, y: 0 };
    Animated.parallel(
      [scale, x, y].map((v, i) => Animated.timing(v, { toValue: i ? 0 : 1, duration: 150, useNativeDriver: true })),
    ).start();
    setZoomed(false);
  };
  const gesture = () => {
    const pinch = Gesture.Pinch()
      .runOnJS(true)
      .onStart(() => setPinched(true))
      .onUpdate((e) => scale.setValue(Math.max(1, Math.min(MAX_ZOOM, base.current.s * e.scale))))
      .onEnd((e) => {
        base.current.s = Math.max(1, Math.min(MAX_ZOOM, base.current.s * e.scale));
        if (base.current.s <= 1.02) reset();
        else setZoomed(true);
      });
    const pan = Gesture.Pan()
      .runOnJS(true)
      .enabled(zoomed)
      .onUpdate((e) => {
        x.setValue(base.current.x + e.translationX);
        y.setValue(base.current.y + e.translationY);
      })
      .onEnd((e) => {
        base.current.x += e.translationX;
        base.current.y += e.translationY;
      });
    const double = Gesture.Tap()
      .runOnJS(true)
      .numberOfTaps(2)
      .onEnd(() => (zoomed ? reset() : undefined));
    return Gesture.Simultaneous(pinch, pan, double);
  };
  // shortcut: zooms about each photo's centre, not the fingers; drag to the detail after.
  const style = { transform: [{ translateX: x }, { translateY: y }, { scale }] };
  return { gesture, style, zoomed, pinched, reset };
}

/** A small dark label over a photo ("Your photo", "1 of 8"). */
function Pill({ text, style }: { text: string; style: object }) {
  return (
    <View
      style={[
        {
          position: "absolute",
          paddingHorizontal: 12,
          paddingVertical: 6,
          borderRadius: radius.badge,
          backgroundColor: BACKDROP_GLASS,
        },
        style,
      ]}
      pointerEvents="none"
    >
      <Text style={{ color: ON_BACKDROP, fontSize: type.subheadline.size, fontWeight: "600" }}>{text}</Text>
    </View>
  );
}

function ReferencePage({
  id,
  width,
  height,
  focus,
  label,
}: {
  id: string;
  width: number;
  height: number;
  focus?: { x: number; y: number };
  label: string;
}) {
  const uri = useDisplay(id);
  const { colors } = useTheme();
  return (
    <View style={{ width, height, backgroundColor: colors.placeholder }}>
      {uri ? (
        <Image
          accessibilityLabel={label}
          source={{ uri }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          contentPosition={
            focus
              ? { left: `${Math.round(focus.x * 100)}%`, top: `${Math.round(focus.y * 100)}%` }
              : { left: "50%", top: "30%" }
          }
          transition={0}
          accessibilityIgnoresInvertColors
        />
      ) : null}
    </View>
  );
}

export function CompareScreen({ route }: { route: { params: RootParams["Compare"] } }) {
  const { photo, confirm } = route.params;
  const { t } = useTranslation();
  const { colors } = useTheme();
  const app = useApp();
  const nav = useNav();
  const insets = useSafeAreaInsets();
  const [options, setOptions] = useState(route.params.options);
  const [selected, setSelected] = useState(route.params.selected);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [panel, setPanel] = useState({ width: 0, height: 0 });
  const [page, setPage] = useState(0);
  const [hint, setHint] = useState(false);
  const zoom = useSyncedZoom();
  const { data: all } = useLocal(allSpecies);
  const bySci = useMemo(() => new Map((all ?? []).map((s) => [s.scientificName, s])), [all]);
  const nameOf = (sci: string) => bySci.get(sci)?.commonName ?? sci;

  const own = useDisplay("photoId" in photo ? photo.photoId : null);
  const yourUri = "uri" in photo ? photo.uri : own;
  const gallery = useReferenceGallery(selected, true);
  const mainCredit = useReferenceCredit(selected, true);
  const ids = [referenceId(selected), ...gallery.ids];
  const credit = page === 0 ? mainCredit : (gallery.credits?.[ids[page]] ?? null);

  // A new species starts at its first photo, unzoomed.
  useEffect(() => {
    setPage(0);
    zoom.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  // The pinch hint shows once, until the first pinch or a few seconds.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    void getMeta<boolean>(app.db, HINT_KEY).then((seen) => {
      if (seen) return;
      setHint(true);
      void setMeta(app.db, HINT_KEY, true);
      timer = setTimeout(() => setHint(false), 4000);
    });
    return () => clearTimeout(timer);
  }, [app.db]);
  useEffect(() => {
    if (zoom.pinched) setHint(false);
  }, [zoom.pinched]);

  const matches = useMemo(() => (all && query.trim() ? matchSpecies(all, query).slice(0, 6) : []), [all, query]);
  const pick = (sci: string) => {
    if (!options.some((o) => o.scientificName === sci)) setOptions([{ scientificName: sci }, ...options]);
    setSelected(sci);
    setSearching(false);
    setQuery("");
  };

  const choose = () => {
    nav.goBack();
    // After the pop, so the verdict sheet rises over Identify.
    setTimeout(
      () => nav.navigate("IdentifyResult", { photoUri: "uri" in photo ? photo.uri : null, scientificName: selected }),
      350,
    );
  };

  const photoBox = {
    flex: 1,
    borderRadius: radius.group,
    overflow: "hidden" as const,
    backgroundColor: colors.placeholder,
  };

  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors.canvas,
        // The iOS bar is transparent over the page: the chips start below it.
        paddingTop: Platform.OS === "ios" ? insets.top + 52 : 0,
        paddingBottom: Math.max(insets.bottom, 12),
      }}
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        style={{ flexGrow: 0 }}
        contentContainerStyle={{ gap: 8, paddingHorizontal: spacing.gutter, paddingVertical: 8, alignItems: "center" }}
      >
        <Tap label={t("compare.search")} selected={searching} onPress={() => setSearching((s) => !s)}>
          <View
            style={{
              width: 44,
              height: 44,
              borderRadius: 22,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: searching ? colors.accent : colors.fill,
            }}
          >
            <Icon name="search" size={19} color={searching ? colors["accent-fg"] : colors.ink} weight="semibold" />
          </View>
        </Tap>
        {options.map((o) => (
          <Chip
            key={o.scientificName}
            label={nameOf(o.scientificName)}
            detail={o.percent !== undefined ? t("identify.percent", { percent: o.percent }) : undefined}
            selected={o.scientificName === selected}
            onPress={() => setSelected(o.scientificName)}
          />
        ))}
      </ScrollView>
      {searching ? (
        <View style={{ paddingHorizontal: spacing.gutter, gap: 8, paddingBottom: 8 }}>
          <TextInput
            autoFocus
            value={query}
            onChangeText={setQuery}
            placeholder={t("identify.typeLabel")}
            placeholderTextColor={colors.muted}
            accessibilityLabel={t("identify.typeLabel")}
            autoCorrect={false}
            returnKeyType="search"
            style={{
              minHeight: 44,
              paddingHorizontal: 16,
              borderRadius: radius.control,
              backgroundColor: colors.fill,
              color: colors.ink,
              fontSize: type.body.size,
            }}
          />
        </View>
      ) : null}
      {searching && matches.length ? (
        <ScrollView keyboardShouldPersistTaps="handled">
          <InsetGroup>
            {matches.map((m) => (
              <ListRow
                key={m.scientificName}
                title={m.commonName ?? m.scientificName}
                subtitle={m.commonName ? m.scientificName : undefined}
                leadingSize={SEARCH_THUMB}
                leading={<SpeciesThumb scientificName={m.scientificName} row={m} size={SEARCH_THUMB} />}
                onPress={() => pick(m.scientificName)}
              />
            ))}
          </InsetGroup>
        </ScrollView>
      ) : (
        <View style={{ flex: 1, paddingHorizontal: spacing.gutter, gap: 10 }}>
          <GestureDetector gesture={zoom.gesture()}>
            <View style={photoBox}>
              {yourUri ? (
                <Animated.View style={[StyleSheet.absoluteFill, zoom.style]}>
                  <Image
                    accessibilityLabel={t("compare.yourPhoto")}
                    source={{ uri: yourUri }}
                    style={StyleSheet.absoluteFill}
                    contentFit="cover"
                    transition={0}
                    accessibilityIgnoresInvertColors
                  />
                </Animated.View>
              ) : null}
              <Pill text={t("compare.yourPhoto")} style={{ top: 12, left: 12 }} />
            </View>
          </GestureDetector>
          <GestureDetector gesture={zoom.gesture()}>
            <View style={photoBox} onLayout={(e) => setPanel(e.nativeEvent.layout)}>
              {panel.width > 0 ? (
                <Animated.View style={[StyleSheet.absoluteFill, zoom.style]}>
                  <FlatList
                    key={selected}
                    data={ids}
                    horizontal
                    pagingEnabled
                    scrollEnabled={!zoom.zoomed}
                    keyExtractor={(i) => i}
                    showsHorizontalScrollIndicator={false}
                    getItemLayout={(_, i) => ({ length: panel.width, offset: panel.width * i, index: i })}
                    onMomentumScrollEnd={(e) => setPage(Math.round(e.nativeEvent.contentOffset.x / panel.width))}
                    renderItem={({ item }) => (
                      <ReferencePage
                        id={item}
                        width={panel.width}
                        height={panel.height}
                        focus={gallery.focus[item]}
                        label={t("compare.reference", { name: nameOf(selected) })}
                      />
                    )}
                  />
                </Animated.View>
              ) : null}
              {ids.length > 1 ? (
                <Pill text={t("compare.position", { n: page + 1, total: ids.length })} style={{ top: 12, right: 12 }} />
              ) : null}
              {credit ? (
                <View
                  pointerEvents="none"
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    bottom: 0,
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    backgroundColor: PHOTO_WASH,
                  }}
                >
                  <Text numberOfLines={2} style={{ color: ON_BACKDROP, fontSize: type.caption.size }}>
                    {credit}
                  </Text>
                </View>
              ) : null}
              {hint ? (
                <View
                  pointerEvents="none"
                  style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center" }]}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      paddingHorizontal: 18,
                      paddingVertical: 10,
                      borderRadius: radius.control,
                      backgroundColor: colors.glass,
                    }}
                  >
                    <Icon name="pinch" size={18} color={colors.ink} weight="semibold" />
                    <Text style={{ color: colors.ink, fontSize: type.subheadline.size, fontWeight: "600" }}>
                      {t("compare.pinchHint")}
                    </Text>
                  </View>
                </View>
              ) : null}
            </View>
          </GestureDetector>
          {ids.length > 1 ? (
            <View
              style={{ flexDirection: "row", justifyContent: "center", gap: 6 }}
              accessible
              accessibilityLabel={t("compare.position", { n: page + 1, total: ids.length })}
            >
              {ids.slice(0, 12).map((i, k) => (
                <View
                  key={i}
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 4,
                    backgroundColor: k === page ? colors.ink : colors.fill,
                  }}
                />
              ))}
            </View>
          ) : null}
        </View>
      )}
      {confirm && !searching ? (
        <View style={{ paddingHorizontal: spacing.gutter, paddingTop: 12, gap: 4 }}>
          <Button label={t("compare.confirm", { name: nameOf(selected) })} onPress={choose} />
          <Button variant="plain" label={t("compare.notThis")} onPress={() => nav.goBack()} />
        </View>
      ) : null}
    </View>
  );
}
