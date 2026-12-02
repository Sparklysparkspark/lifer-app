import { useMemo, useState, type ReactNode } from "react";
import { FlatList, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useApp, useLocal } from "../app/AppContext";
import { useTripBarInset } from "../navigation/clearance";
import { useHeader } from "../navigation/useHeader";
import { useNav } from "../navigation/types";
import { listAlbums } from "../store/browse";
import { useTheme } from "../theme/useTheme";
import { CoverCard, EmptyState, Segmented } from "../ui";
import { CARD_MIN } from "../ui/sizeClass";
import { usePullRefresh } from "../ui/usePullRefresh";
import { useSizeClass } from "../ui/useSizeClass";
import { TripsScreen } from "./TripsScreen";
import { ALBUM_ARRANGE_LABEL } from "../labels";

type Arrange = "name" | "count";

function AlbumsList({ header }: { header: ReactNode }) {
  const { t } = useTranslation();
  const app = useApp();
  const nav = useNav();
  const { colors } = useTheme();
  const sizes = useSizeClass();
  const tripBar = useTripBarInset();
  const [arrange, setArrange] = useState<Arrange>("name");
  const [query, setQuery] = useState("");
  const { data } = useLocal(listAlbums);
  const pull = usePullRefresh(app.mode === "paired" ? () => void app.sync.run() : undefined, app.sync.syncing);

  useHeader({
    title: t("tabs.albums"),
    search: { placeholder: t("albums.searchPlaceholder"), onChange: setQuery, hideWhenScrolling: true },
    items: [
      {
        type: "menu",
        key: "arrange",
        label: t("albums.arrange"),
        icon: "filter",
        items: (["name", "count"] as const).map((a) => ({
          type: "action",
          label: t(ALBUM_ARRANGE_LABEL[a]),
          checked: arrange === a,
          onPress: () => setArrange(a),
        })),
      },
    ],
  });

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = (data ?? []).filter((a) => !q || a.name.toLowerCase().includes(q));
    return arrange === "count" ? [...rows].sort((a, b) => b.count - a.count) : rows;
  }, [data, query, arrange]);
  // Covers from a minimum width: two across on a phone, more on a wide window.
  const columns = sizes.columns(CARD_MIN.large);
  // Whole rows only, so the last row's cover keeps its width.
  const padded =
    shown.length % columns
      ? [...shown, ...Array.from({ length: columns - (shown.length % columns) }, () => null)]
      : shown;

  return (
    <View style={{ flex: 1, backgroundColor: colors.canvas }}>
      <FlatList
        key={columns}
        data={padded}
        numColumns={columns}
        keyExtractor={(a, i) => a?.id ?? `pad${i}`}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        ListHeaderComponent={<View style={{ marginHorizontal: -16 }}>{header}</View>}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 0, paddingBottom: 24 + tripBar, gap: 16 }}
        columnWrapperStyle={{ gap: 12 }}
        onRefresh={pull.onRefresh}
        refreshing={pull.refreshing}
        renderItem={({ item }) =>
          item ? (
            <CoverCard
              kind="album"
              id={item.id}
              name={item.name}
              detail={item.count.toLocaleString("en")}
              coverPhotoId={item.coverPhotoId}
              crop={item.coverCrop}
              icon="albums"
              label={t("albums.cardLabel", { name: item.name, n: item.count })}
              onPress={() => nav.navigate("Photos", { title: item.name, scope: { kind: "album", id: item.id } })}
            />
          ) : (
            <View style={{ flex: 1 }} />
          )
        }
        ListEmptyComponent={
          data ? (
            <EmptyState
              icon="albums"
              title={query.trim() ? t("albums.noMatch", { query: query.trim() }) : t("albums.emptyTitle")}
              line={query.trim() ? undefined : t(app.mode === "paired" ? "albums.emptyPaired" : "albums.empty")}
            />
          ) : undefined
        }
      />
    </View>
  );
}

const SEGMENTS = ["albums", "trips"] as const;

/** The Albums tab: covers two across as on the desktop (an album opens as a Gallery grid), or Trips, switched by a native control. */
export function AlbumsScreen() {
  const { t } = useTranslation();
  const app = useApp();
  const selected = app.settings.albumsSegment === "trips" ? 1 : 0;
  const header = (
    <Segmented
      label={t("albums.segments")}
      values={[t("tabs.albums"), t("tabs.trips")]}
      selected={selected}
      onChange={(i) => void app.updateSettings({ albumsSegment: SEGMENTS[i] })}
    />
  );
  return selected === 1 ? <TripsScreen header={header} /> : <AlbumsList header={header} />;
}
