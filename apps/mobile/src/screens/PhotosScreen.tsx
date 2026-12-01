import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { useScopedPhotos } from "../collection/scopedPhotos";
import { useHeader } from "../navigation/useHeader";
import { useNav, type RootParams } from "../navigation/types";
import { PhotoGrid } from "../photos/PhotoGrid";
import { useTheme } from "../theme/useTheme";
import { EmptyState, PageTitle } from "../ui";

/** The Gallery grid, its View menu and Filters, scoped to one album or one trip. */
export function PhotosScreen({ route }: { route: { params: RootParams["Photos"] } }) {
  const { title, scope } = route.params;
  const { t } = useTranslation();
  const { colors } = useTheme();
  const nav = useNav();
  const { photos, filtering, items, filterLine, grid } = useScopedPhotos(
    scope.kind === "album" ? { albumId: scope.id } : { tripId: scope.id },
  );
  useHeader({ title, noAccount: true, options: { headerLargeTitleEnabled: false }, items });

  return (
    <View style={{ flex: 1, backgroundColor: colors.canvas }}>
      <PhotoGrid
        photos={photos ?? []}
        byMonth
        {...grid}
        header={
          <View>
            <PageTitle text={title} />
            {filterLine}
          </View>
        }
        onOpen={(index) => nav.navigate("Viewer", { ids: (photos ?? []).map((p) => p.photoId), index })}
        empty={
          !photos ? undefined : (
            <EmptyState
              icon="gallery"
              title={t(
                filtering ? "gallery.nothingHere" : scope.kind === "album" ? "albums.emptyAlbum" : "trips.noPhotos",
              )}
            />
          )
        }
      />
    </View>
  );
}
