import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { BackHandler, ScrollView, Text, View } from "react-native";
import type { SearchBarCommands } from "react-native-screens";
import { Image } from "expo-image";
import { useFocusEffect } from "@react-navigation/native";
import * as ImagePicker from "expo-image-picker";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useApp, useIdStatus, useLocal } from "../app/AppContext";
import { keepMine, loadChecks, rememberCheck, vectorText, type Recent } from "../identify/checks";
import type { Identification, PhotoMeta } from "../identify/offlineId";
import { photoMeta } from "../identify/photoMeta";
import { currentPosition } from "../location/position";
import { useHeader, type BarItem } from "../navigation/useHeader";
import { useTabClearance } from "../navigation/clearance";
import { useNav } from "../navigation/types";
import { matchSpecies } from "../search/species";
import { allSpecies } from "../store/marks";
import type { SpeciesSuggestion } from "@lifer/shared";
import { groupOf } from "../theme/groups";
import { radius, spacing, type } from "../theme/theme";
import { useTheme } from "../theme/useTheme";
import {
  EmptyState,
  GroupHeader,
  Icon,
  InlineError,
  InsetGroup,
  ListRow,
  Note,
  RoundCapsule,
  type IconName,
} from "../ui";
import { verdictKey, verdictShort } from "./parts/verdict";
import {
  DisagreeCard,
  Matching,
  ProbableCard,
  SEARCH_THUMB,
  SpeciesThumb,
  SuggestionRows,
  TopPick,
} from "./parts/IdentifyParts";
import { IdentifyCamera } from "./parts/IdentifyCamera";

export { rememberCheck, type Recent };

export { verdictKey, verdictShort };

type Match =
  { state: "idle" } | { state: "matching" } | { state: "done"; result: Identification } | { state: "failed" };

interface Picked {
  uri: string;
  meta: PhotoMeta;
}

/**
 * "Is this a lifer?": opens on the camera, with the library and name search beside the shutter. With
 * offline identification on the phone, a photo gets species suggestions (provisional until the computer
 * checks them at sync); without it, the photo is shown for reference and the name does the finding.
 */
export function IdentifyScreen() {
  const { t } = useTranslation();
  const { colors, appearance } = useTheme();
  const nav = useNav();
  const app = useApp();
  const id = useIdStatus();
  const insets = useSafeAreaInsets();
  const clearance = useTabClearance();
  const [photo, setPhoto] = useState<Picked | null>(null);
  const [match, setMatch] = useState<Match>({ state: "idle" });
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Search and recent checks, opened from the camera's search button.
  const [listOpen, setListOpen] = useState(false);
  const deferred = useDeferredValue(query);
  const { data: all } = useLocal(allSpecies);
  const { data: recent } = useLocal(loadChecks, [app.version]);
  const run = useRef(0);
  const searchRef = useRef<SearchBarCommands>(null);
  const onCamera = !photo && !listOpen;

  const toCamera = () => {
    run.current++;
    setPhoto(null);
    setMatch({ state: "idle" });
    setListOpen(false);
    setQuery("");
    setError(null);
    searchRef.current?.clearText();
  };
  const toCameraRef = useRef(toCamera);
  toCameraRef.current = toCamera;
  const openSearch = () => {
    setError(null);
    setListOpen(true);
    // shortcut: waits for the bar to show before focusing; a slow device may need a second tap.
    setTimeout(() => searchRef.current?.focus(), 350);
  };
  // Every state off the camera (a photo, its matching or failure, the name search) closes back to it.
  const closeItem: BarItem = {
    type: "button",
    key: "close",
    label: t("identify.backToCamera"),
    icon: "close",
    onPress: toCamera,
  };
  useHeader({
    title: t("tabs.identify"),
    leading: onCamera ? [] : [closeItem],
    search: {
      placeholder: t("identify.typeLabel"),
      onChange: setQuery,
      hideWhenScrolling: false,
      ref: searchRef,
      onCancel: () => (photo ? undefined : toCamera()),
    },
    // The camera goes edge to edge; the bar returns with the list.
    options: { headerShown: !onCamera },
  });
  // Android's back does the same as the close button, while this tab shows.
  useFocusEffect(
    useCallback(() => {
      if (onCamera) return;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => (toCameraRef.current(), true));
      return () => sub.remove();
    }, [onCamera]),
  );
  // White status text over the camera. Native tabs take it from the root's Tabs screen, as in the Gallery.
  const barStyle = onCamera || appearance === "dark" ? "light" : "dark";
  useFocusEffect(
    useCallback(() => {
      const root = nav.getParent?.()?.getParent();
      root?.setOptions({ statusBarStyle: barStyle });
      return () => root?.setOptions({ statusBarStyle: undefined });
    }, [nav, barStyle]),
  );

  const matches = useMemo(
    () => (all && deferred.trim() ? matchSpecies(all, deferred).slice(0, 8) : []),
    [all, deferred],
  );
  const searching = deferred.trim().length > 0;
  const bySci = useMemo(() => new Map((all ?? []).map((s) => [s.scientificName, s])), [all]);
  const checks = (recent ?? []).filter((r) => bySci.has(r.scientificName));
  const disagree = (recent ?? []).find((r) => r.hubSuggests);
  const ready = app.offlineId.ready;
  // Set up by pairing alone: while the download runs, a quiet line says so and name search works.
  const preparing =
    !ready &&
    app.offlineId.supported &&
    app.settings.offlineId &&
    (id.phase === "idle" || id.phase === "downloading" || id.phase === "syncing" || id.phase === "waiting");
  const preparingText =
    id.phase === "waiting"
      ? t("identify.preparingWifi")
      : id.phase === "downloading" && id.total
        ? t("identify.preparingPercent", { percent: Math.floor((100 * id.done) / id.total) })
        : t("identify.preparing");

  // A pick from the list or a recent check opens the verdict over the photo.
  const check = (scientificName: string, uri: string | null = photo?.uri ?? null) =>
    nav.navigate("IdentifyResult", { photoUri: uri, scientificName });

  const identify = useCallback(
    async (p: Picked) => {
      const mine = ++run.current;
      setMatch({ state: "matching" });
      try {
        const result = await app.offlineId.identify(p.uri, p.meta);
        if (mine !== run.current) return;
        setMatch({ state: "done", result });
        const top = result.suggestions[0];
        if (top)
          await rememberCheck(app.db, {
            scientificName: top.scientific_name,
            photoUri: p.uri,
            provisional: true,
            pending: {
              vectors: result.vectors.map(vectorText),
              modelVersion: result.modelVersion,
              takenAt: p.meta.takenAt?.toISOString() ?? null,
              lat: p.meta.lat,
              lon: p.meta.lon,
            },
          });
        app.bump();
      } catch {
        if (mine === run.current) setMatch({ state: "failed" });
      }
    },
    [app],
  );

  // Development only: the dev driver hands a photo in as the picker would (dev/identifyDemo.ts).
  useEffect(() => {
    if (!__DEV__) return;
    const g = globalThis as unknown as { __liferIdentify?: { pick(uri: string, meta: PhotoMeta): void } };
    g.__liferIdentify = {
      pick: (uri, meta) => {
        const picked = { uri, meta: { ...meta, takenAt: meta.takenAt ? new Date(meta.takenAt) : null } };
        setPhoto(picked);
        if (app.offlineId.ready) void identify(picked);
        else setMatch({ state: "idle" });
      },
    };
    return () => void (g.__liferIdentify = undefined);
  }, [app.offlineId, identify]);

  async function takeIn(uri: string, exif: Parameters<typeof photoMeta>[0], takenNow: boolean) {
    const meta = photoMeta(exif);
    // A photo taken now was taken here: the last known position, never a prompt.
    if (takenNow) {
      const fix = await currentPosition(false);
      if (fix.status === "ok") Object.assign(meta, { lat: fix.position.lat, lon: fix.position.lon });
      meta.takenAt ??= new Date();
    }
    const picked = { uri, meta };
    setError(null);
    setPhoto(picked);
    if (app.offlineId.ready) void identify(picked);
    else setMatch({ state: "idle" });
  }

  async function choosePhoto() {
    setError(null);
    try {
      // The original file at full quality: matching reads the photo's own pixels and EXIF. The system
      // picker needs no photo library permission (MR10, MR11).
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        quality: 1,
        exif: true,
        preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
      });
      const asset = !res.canceled ? res.assets[0] : undefined;
      if (asset) await takeIn(asset.uri, asset.exif, false);
    } catch {
      setError(t("identify.cameraFailed"));
    }
  }

  const compare = (selected: string, options: { scientificName: string; percent?: number }[], uri: string | null) =>
    uri ? nav.navigate("Compare", { photo: { uri }, options, selected, confirm: true }) : check(selected, null);

  const suggestionOptions = (s: SpeciesSuggestion[]) =>
    s.map((x) => ({ scientificName: x.scientific_name, percent: x.matchPercent }));

  const row = (r: Recent) => {
    const s = bySci.get(r.scientificName)!;
    return (
      <ListRow
        key={`${r.photoUri ?? ""}|${r.scientificName}`}
        title={s.commonName ?? s.scientificName}
        subtitle={t(verdictShort(s))}
        leadingSize={52}
        leading={
          r.photoUri ? (
            <Image
              source={{ uri: r.photoUri }}
              style={{ width: 52, height: 52, borderRadius: 10 }}
              contentFit="cover"
              transition={0}
              accessibilityIgnoresInvertColors
            />
          ) : (
            <View
              style={{
                width: 52,
                height: 52,
                borderRadius: 10,
                backgroundColor: colors.placeholder,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Icon
                name={groupOf(s.taxonClass).id as IconName}
                size={26}
                color={colors[groupOf(s.taxonClass).color]}
                weight="regular"
              />
            </View>
          )
        }
        // A suggestion the person hasn't chosen opens Compare, where they can.
        onPress={() =>
          r.provisional
            ? compare(r.scientificName, [{ scientificName: r.scientificName }], r.photoUri)
            : check(r.scientificName, r.photoUri)
        }
      />
    );
  };

  const results = (result: Identification) => {
    const [top, ...rest] = result.suggestions;
    if (!top) return <InlineError message={t("identify.failed")} />;
    const options = suggestionOptions(result.suggestions);
    const open = (s: SpeciesSuggestion) => compare(s.scientific_name, options, photo?.uri ?? null);
    const footnote = app.paired ? (
      <Text
        style={{ color: colors.muted, fontSize: type.footnote.size, paddingHorizontal: spacing.page, paddingTop: 10 }}
      >
        {t("identify.provisional")}
      </Text>
    ) : null;
    return top.confident ? (
      <View>
        <TopPick s={top} row={bySci.get(top.scientific_name)} onPress={() => open(top)} />
        {footnote}
        {rest.length ? (
          <>
            <GroupHeader text={t("identify.otherSuggestions")} />
            <SuggestionRows items={rest} rows={bySci} onPress={open} />
          </>
        ) : null}
      </View>
    ) : (
      <View>
        {top.probably ? <ProbableCard group={top.probably} /> : null}
        {footnote}
        <GroupHeader text={t("identify.suggestions")} />
        <SuggestionRows items={result.suggestions} rows={bySci} onPress={open} />
      </View>
    );
  };

  const onPhoto = !!photo && ready;

  if (onCamera)
    return (
      <IdentifyCamera
        onShot={(uri, exif) => void takeIn(uri, exif, true)}
        onFail={() => setError(t("identify.cameraFailed"))}
        onLibrary={() => void choosePhoto()}
        onSearch={openSearch}
        note={!!disagree}
        error={error}
        bottom={Math.max(insets.bottom, clearance)}
      />
    );

  return (
    <View style={{ flex: 1, backgroundColor: colors.canvas }}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{
          paddingBottom: Math.max(insets.bottom, clearance) + 24,
          gap: 0,
        }}
      >
        {!photo ? (
          <Text
            style={{
              color: colors.muted,
              fontSize: type.body.size,
              paddingHorizontal: 20,
              paddingTop: 6,
              paddingBottom: 12,
            }}
          >
            {t("identify.lead")}
          </Text>
        ) : null}
        {disagree && !searching && !photo ? (
          <View style={{ paddingBottom: 12, paddingTop: photo ? 6 : 0 }}>
            <DisagreeCard
              photoUri={disagree.photoUri}
              scientificName={disagree.hubSuggests!}
              name={bySci.get(disagree.hubSuggests!)?.commonName ?? disagree.hubSuggests!}
              onCompare={() =>
                compare(
                  disagree.hubSuggests!,
                  [{ scientificName: disagree.hubSuggests! }, { scientificName: disagree.scientificName }],
                  disagree.photoUri,
                )
              }
              onKeep={() => void keepMine(app.db, disagree.photoUri, disagree.scientificName).then(app.bump)}
            />
          </View>
        ) : null}
        {app.mode === "standalone" ? (
          <View style={{ paddingHorizontal: 20, paddingBottom: 12 }}>
            <Note text={t("identify.smartNote")} />
          </View>
        ) : null}
        {photo ? (
          <View style={{ paddingHorizontal: 16, paddingTop: 6, paddingBottom: 12 }}>
            <Image
              accessibilityLabel={t("identify.photoLabel")}
              source={{ uri: photo.uri }}
              contentFit="cover"
              style={{ height: 300, borderRadius: radius.group, backgroundColor: colors.placeholder }}
              accessibilityIgnoresInvertColors
            />
            <View style={{ position: "absolute", right: 30, bottom: 26 }}>
              <RoundCapsule
                onPhoto
                size={48}
                items={[
                  { icon: "choosePhoto", label: t("identify.chooseAnother"), onPress: () => void choosePhoto() },
                  { icon: "camera", label: t("identify.take"), onPress: toCamera },
                ]}
              />
            </View>
          </View>
        ) : null}
        {error ? (
          <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
            <InlineError message={error} />
          </View>
        ) : null}
        {searching ? (
          matches.length > 0 ? (
            <InsetGroup>
              {matches.map((m) => (
                <ListRow
                  key={m.scientificName}
                  title={m.commonName ?? m.scientificName}
                  subtitle={`${t(verdictShort(m))}${m.commonName ? `. ${m.scientificName}` : ""}`}
                  leadingSize={SEARCH_THUMB}
                  leading={<SpeciesThumb scientificName={m.scientificName} row={m} size={SEARCH_THUMB} />}
                  onPress={() => check(m.scientificName)}
                />
              ))}
            </InsetGroup>
          ) : all ? (
            <View style={{ paddingHorizontal: 20 }}>
              <Note text={t("identify.noMatch")} />
            </View>
          ) : null
        ) : photo && onPhoto && match.state !== "idle" ? (
          match.state === "matching" ? (
            <Matching />
          ) : match.state === "failed" ? (
            <View style={{ paddingHorizontal: 16 }}>
              <InlineError
                message={t("identify.failed")}
                retry={{ label: t("viewer.retry"), icon: "retry", onPress: () => void identify(photo) }}
              />
            </View>
          ) : (
            results(match.result)
          )
        ) : photo && !ready ? (
          <View style={{ paddingHorizontal: 20 }}>
            <Note text={preparing ? preparingText : t("identify.noModelNote")} />
          </View>
        ) : checks.length > 0 ? (
          <>
            <GroupHeader text={t("identify.recent")} />
            <InsetGroup>{checks.map(row)}</InsetGroup>
          </>
        ) : !photo ? (
          <EmptyState icon="identify" title={t("identify.emptyTitle")} line={t("identify.emptyLine")} />
        ) : null}
      </ScrollView>
    </View>
  );
}
