// The Gallery's grid controls for the photos in one album or trip: pinch for columns, the View menu and Filters.
import { useCallback, useEffect, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useApp } from "../app/AppContext";
import { useNav } from "../navigation/types";
import type { BarItem } from "../navigation/useHeader";
import type { Columns } from "../photos/pinch";
import { keepSame, libraryShapes, type ShapedPhoto } from "../store/browse";
import { type } from "../theme/theme";
import { useTheme } from "../theme/useTheme";
import { Button } from "../ui";
import { galleryFilter, galleryFilterCount, seamless, useCollectionView, type GalleryView } from "./view";
import { photoViewMenu, viewAndFilters } from "./viewBar";

/** Pinching sets the columns and leaves keep-aspect, as the Gallery does. */
export function useGridPinch(view: GalleryView, update: (patch: Partial<GalleryView>) => void) {
  return useCallback(
    (next: Columns) => {
      if (next !== view.columns || view.aspect) update({ columns: next, aspect: false });
    },
    [view.columns, view.aspect, update],
  );
}

export function useScopedPhotos(only: { albumId: string } | { tripId: string }) {
  const { t } = useTranslation();
  const app = useApp();
  const nav = useNav();
  const { colors } = useTheme();
  const { photos: view, updatePhotos: update, clearPhotosFilters } = useCollectionView();
  const [photos, setPhotos] = useState<ShapedPhoto[] | null>(null);
  const filter = { ...galleryFilter(view, app.mode === "paired"), ...only, scope: "library" as const };
  const filterKey = JSON.stringify(filter);
  const filtersOn = galleryFilterCount(view);
  const onPinch = useGridPinch(view, update);

  useEffect(() => {
    let alive = true;
    void libraryShapes(app.db, filter).then((p) => alive && setPhotos((was) => keepSame(was, p)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app.db, app.version, filterKey]);

  const items: BarItem[] = viewAndFilters(t, photoViewMenu(t, view, update), filtersOn, () =>
    nav.navigate("Filters", { scope: "photos" }),
  );
  const filterLine: ReactElement | null = filtersOn ? (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, paddingVertical: 4 }}>
      <Text style={{ flex: 1, color: colors.muted, fontSize: type.footnote.size }}>
        {t("gallery.photosFiltered", { n: photos?.length ?? 0 })}
      </Text>
      <Button variant="plain" compact label={t("collection.clearFilters")} onPress={clearPhotosFilters} />
    </View>
  ) : null;

  return {
    photos,
    filtering: filtersOn > 0,
    items,
    filterLine,
    grid: {
      columns: view.columns,
      aspect: view.aspect,
      continuous: seamless(view),
      onPinch,
    },
  };
}
