import { useMemo, useState, type ReactNode } from "react";
import { FlatList, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { useTranslation } from "react-i18next";
import { localIsoDate } from "@lifer/shared";
import { useLocal } from "../app/AppContext";
import { rangeText } from "../format/dates";
import { useTripBarInset } from "../navigation/clearance";
import { useHeader } from "../navigation/useHeader";
import { useNav } from "../navigation/types";
import { useFeatured } from "../photos/CachedTile";
import type { Crop } from "../photos/crop";
import { nearTargets, tripCoverCrops, tripCovers } from "../store/browse";
import { listTrips, type TripRow } from "../store/library";
import { listRegions, regionKeysByHubId, regionProgress } from "../store/regions";
import { ON_BACKDROP, PHOTO_WASH, radius, type } from "../theme/theme";
import { useTheme } from "../theme/useTheme";
import { CoverCard, EmptyState, ProgressBar, Tap } from "../ui";
import { CARD_MIN } from "../ui/sizeClass";
import { useSizeClass } from "../ui/useSizeClass";

function dayOf(trip: TripRow): { day: number; of: number | null } | null {
  if (!trip.startDate) return null;
  const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
  const day = Math.floor((ms(localIsoDate()) - ms(trip.startDate)) / 86_400_000) + 1;
  return {
    day: Math.max(1, day),
    of: trip.endDate ? Math.floor((ms(trip.endDate) - ms(trip.startDate)) / 86_400_000) + 1 : null,
  };
}

function SectionTitle({ text }: { text: string }) {
  const { colors } = useTheme();
  return (
    <Text
      accessibilityRole="header"
      style={{
        color: colors.ink,
        fontSize: type["title-3"].size,
        fontWeight: "700",
        paddingHorizontal: 20,
        paddingTop: 24,
        paddingBottom: 10,
      }}
    >
      {text}
    </Text>
  );
}

function NowCard({
  trip,
  regionName,
  progress,
  targetsLeft,
  cover,
  crop,
  onOpen,
}: {
  trip: TripRow;
  regionName: string | null;
  progress: { seen: number; total: number } | null;
  targetsLeft: number;
  cover: string | null;
  crop?: Crop | null;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { uri } = useFeatured("trip", trip.id, cover, crop);
  const d = dayOf(trip);
  const line = [d ? t(d.of ? "trips.dayOf" : "trips.day", { day: d.day, of: d.of }) : null, regionName]
    .filter(Boolean)
    .join(", ");
  return (
    <View
      style={{
        marginHorizontal: 16,
        marginTop: 14,
        borderRadius: radius.group + 2,
        overflow: "hidden",
        backgroundColor: colors.surface,
        borderWidth: 1,
        borderColor: colors.hairline,
      }}
    >
      <Tap label={t("trips.nowLabel", { name: trip.name, line })} onPress={onOpen}>
        {/* A trip with no photos yet (tripCovers already falls back to its best photo) has no picture area at all. */}
        <View
          style={{
            minHeight: cover ? 150 : 0,
            backgroundColor: cover ? colors.placeholder : undefined,
            justifyContent: "flex-end",
          }}
        >
          {uri ? (
            <Image
              source={{ uri }}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              transition={0}
              accessibilityIgnoresInvertColors
            />
          ) : null}
          <View style={{ backgroundColor: cover ? PHOTO_WASH : undefined, paddingHorizontal: 16, paddingVertical: 12 }}>
            <Text
              style={{
                color: cover ? ON_BACKDROP : colors.muted,
                opacity: 0.9,
                fontSize: type.footnote.size,
                fontWeight: "600",
                letterSpacing: 0.3,
                textTransform: "uppercase",
              }}
            >
              {t("trips.now")}
            </Text>
            <Text
              style={{ color: cover ? ON_BACKDROP : colors.ink, fontSize: type["title-2"].size, fontWeight: "700" }}
            >
              {trip.name}
            </Text>
            {line ? (
              <Text
                style={{ color: cover ? ON_BACKDROP : colors.muted, opacity: 0.9, fontSize: type.subheadline.size }}
              >
                {line}
              </Text>
            ) : null}
          </View>
        </View>
      </Tap>
      <View style={{ padding: 16, paddingTop: 12, gap: 10 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Text
            style={{
              flexGrow: 1,
              flexShrink: 1,
              color: colors.ink,
              fontSize: type.subheadline.size,
              fontWeight: "600",
            }}
          >
            {progress
              ? t("trips.progress", { seen: progress.seen, total: progress.total })
              : t("trips.speciesCount", { n: trip.species })}
          </Text>
          {progress ? (
            <Text style={{ color: colors.muted, fontSize: type.subheadline.size }}>
              {t("trips.targetsLeft", { n: targetsLeft })}
            </Text>
          ) : null}
        </View>
        {progress ? (
          <ProgressBar
            fraction={progress.total ? progress.seen / progress.total : 0}
            label={t("trips.progress", { seen: progress.seen, total: progress.total })}
          />
        ) : null}
      </View>
    </View>
  );
}

/** Trips side by side as covers, the same grid as Albums. */
function TripGrid({
  trips,
  covers,
  crops,
}: {
  trips: TripRow[];
  covers: Record<string, string>;
  crops: Record<string, Crop>;
}) {
  const { t } = useTranslation();
  const nav = useNav();
  const columns = useSizeClass().columns(CARD_MIN.large);
  const rows: (TripRow | null)[][] = [];
  for (let i = 0; i < trips.length; i += columns)
    rows.push(Array.from({ length: columns }, (_, k) => trips[i + k] ?? null));
  return (
    <View style={{ paddingHorizontal: 16, gap: 16 }}>
      {rows.map((row) => (
        <View key={row.map((x) => x?.id ?? "").join()} style={{ flexDirection: "row", gap: 12 }}>
          {row.map((x, k) =>
            x ? (
              <CoverCard
                key={x.id}
                kind="trip"
                id={x.id}
                name={x.name}
                detail={rangeText(t, x.startDate, x.endDate) || t("trips.speciesCount", { n: x.species })}
                coverPhotoId={covers[x.id]}
                crop={crops[x.id]}
                icon="trips"
                label={[x.name, rangeText(t, x.startDate, x.endDate), t("trips.speciesCount", { n: x.species })]
                  .filter(Boolean)
                  .join(", ")}
                onPress={() => nav.navigate("Trip", { id: x.id })}
              />
            ) : (
              <View key={`pad${k}`} style={{ flex: 1 }} />
            ),
          )}
        </View>
      ))}
    </View>
  );
}

/** Trips: the active trip leads, then upcoming and past trips as covers; your targets open from the bar. */
export function TripsScreen({ header }: { header?: ReactNode } = {}) {
  const { t } = useTranslation();
  const nav = useNav();
  const { colors } = useTheme();
  const [query, setQuery] = useState("");
  const tripBar = useTripBarInset();

  useHeader({
    title: t("tabs.albums"),
    search: { placeholder: t("trips.searchPlaceholder"), onChange: setQuery },
    items: [
      {
        type: "button",
        key: "targets",
        label: t("trips.yourTargets"),
        icon: "target",
        onPress: () => nav.navigate("Targets"),
      },
      { type: "button", key: "start", label: t("trips.start"), icon: "add", onPress: () => nav.navigate("StartTrip") },
    ],
  });

  const { data } = useLocal(async (db) => {
    const trips = await listTrips(db, localIsoDate());
    const active = trips.find((x) => x.active) ?? null;
    const regions = await listRegions(db);
    const tripKeys = active?.regionId ? await regionKeysByHubId(db, active.regionId) : [];
    return {
      trips,
      active,
      progress: tripKeys.length ? await regionProgress(db, tripKeys[0]) : null,
      targetsLeft: tripKeys.length ? (await nearTargets(db, tripKeys, 500)).length : 0,
      covers: await tripCovers(db),
      coverCrops: await tripCoverCrops(db),
      regionName: tripKeys.length ? (regions.find((r) => r.key === tripKeys[0])?.name ?? null) : null,
    };
  });

  const q = query.trim().toLowerCase();
  const rest = useMemo(
    () => (data?.trips ?? []).filter((x) => !x.active && (!q || x.name.toLowerCase().includes(q))),
    [data, q],
  );
  const upcoming = rest.filter((x) => x.startDate && x.startDate > localIsoDate());
  const past = rest.filter((x) => !upcoming.includes(x));

  const nothing = !!data && data.trips.length === 0;

  return (
    <View style={{ flex: 1, backgroundColor: colors.canvas }}>
      <FlatList
        style={{ flex: 1 }}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingBottom: 32 + tripBar }}
        data={[0]}
        keyExtractor={() => "trips"}
        renderItem={() => (
          <View>
            {header}
            {data?.active && !q ? (
              <NowCard
                trip={data.active}
                regionName={data.regionName}
                progress={data.progress}
                targetsLeft={data.targetsLeft}
                cover={data.covers[data.active.id] ?? null}
                crop={data.coverCrops[data.active.id]}
                onOpen={() => nav.navigate("Trip", { id: data.active!.id })}
              />
            ) : null}

            {data && upcoming.length > 0 ? (
              <>
                <SectionTitle text={t("trips.upcoming")} />
                <TripGrid trips={upcoming} covers={data.covers} crops={data.coverCrops} />
              </>
            ) : null}
            {data && past.length > 0 ? (
              <>
                <SectionTitle text={t("trips.past")} />
                <TripGrid trips={past} covers={data.covers} crops={data.coverCrops} />
              </>
            ) : null}
            {nothing ? (
              <EmptyState
                icon="trips"
                title={t("trips.emptyTitle")}
                line={t("trips.empty")}
                action={{ label: t("trips.start"), onPress: () => nav.navigate("StartTrip") }}
              />
            ) : null}
            {!nothing && q && rest.length === 0 ? (
              <EmptyState icon="search" title={t("trips.noMatch", { query: query.trim() })} />
            ) : null}
          </View>
        )}
      />
    </View>
  );
}
