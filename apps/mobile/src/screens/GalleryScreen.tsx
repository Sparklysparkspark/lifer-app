import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { useApp, useLocal, useSmartStatus } from "../app/AppContext";
import { useGridPinch } from "../collection/scopedPhotos";
import { galleryFilter, galleryFilterCount, gridContinuous, seamless, useCollectionView } from "../collection/view";
import { photoViewMenu } from "../collection/viewBar";
import { useHeader } from "../navigation/useHeader";
import { useNav } from "../navigation/types";
import { monthTitle } from "../photos/gridData";
import { monthOf } from "../photos/layout";
import { PhotoGrid } from "../photos/PhotoGrid";
import type { Columns } from "../photos/pinch";
import { removeSearchPart, type SearchPart } from "../search/searchParts";
import { matchSpecies } from "../search/species";
import { keepSame, libraryShapes, monthPlaces, type ShapedPhoto } from "../store/browse";
import { photoCount, photosForSpecies, type GridPhoto } from "../store/library";
import { allSpecies } from "../store/marks";
import { useTheme } from "../theme/useTheme";
import { Button, Chip, EmptyState } from "../ui";
import { GalleryHeader, type GalleryHeaderHandle } from "./GalleryHeader";

const SEARCH_DELAY_MS = 250;

/**
 * Gallery: the whole library by date from the saved thumbnails, under a title laid over the photos as in
 * Photos. Search works offline over species names and synonyms; when the hub answers, its richer search joins in.
 */
export function GalleryScreen() {
  const { t } = useTranslation();
  const app = useApp();
  const nav = useNav();
  const { colors, appearance } = useTheme();
  const insets = useSafeAreaInsets();
  const { gallery: view, updateGallery: update, clearGalleryFilters } = useCollectionView();
  const [photos, setPhotos] = useState<ShapedPhoto[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<GridPhoto[] | null>(null);
  const [hubBusy, setHubBusy] = useState(false);
  const [onPhone, setOnPhone] = useState(false);
  // How the phone read the search, shown as tokens from two parts up like the desktop's.
  const [parts, setParts] = useState<SearchPart[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  // Results have their own size, 3 across as in Photos, whatever the library's grid is pinched to.
  const [searchColumns, setSearchColumns] = useState<Columns>(3);
  const [atTop, setAtTop] = useState(true);
  const [overlay, setOverlay] = useState(insets.top + 64);
  const headerRef = useRef<GalleryHeaderHandle>(null);
  const smartStatus = useSmartStatus();
  const seq = useRef(0);
  const { data: facets } = useLocal(async (db) => ({
    places: await monthPlaces(db),
    total: await photoCount(db),
  }));

  const filter = galleryFilter(view, app.mode === "paired");
  const filterKey = JSON.stringify(filter);
  const filtering = galleryFilterCount(view) > 0;

  // First screenful at once, then the rest: a 60,000 photo library paints before it finishes loading. A sync
  // reloads the whole list in one go and keeps the one shown when nothing changed, so the grid stays where it is.
  const loadedFor = useRef<string | null>(null);
  useEffect(() => {
    let alive = true;
    const fresh = loadedFor.current !== filterKey;
    loadedFor.current = filterKey;
    void (async () => {
      if (fresh) {
        const first = await libraryShapes(app.db, filter, 300);
        if (!alive) return;
        setPhotos(first);
        setLoaded(true);
      }
      const all = await libraryShapes(app.db, filter);
      if (!alive) return;
      setPhotos((was) => keepSame(was, all));
      setLoaded(true);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app.db, app.version, filterKey]);

  useEffect(() => {
    const text = query.trim();
    const mine = ++seq.current;
    if (!text) {
      setFound(null);
      setHubBusy(false);
      setOnPhone(false);
      setParts([]);
      return;
    }
    const timer = setTimeout(async () => {
      // Smart search offline answers on its own: the desktop's query reading and ranking over this phone's data.
      if (app.smart.ready) {
        setHubBusy(true);
        const ranked = await app.smart.search(text);
        if (mine !== seq.current) return;
        setHubBusy(false);
        if (ranked) {
          setFound(ranked.photos);
          setParts(ranked.parts);
          setOnPhone(true);
          return;
        }
      }
      setOnPhone(false);
      setParts([]);
      const species = await allSpecies(app.db);
      const names = matchSpecies(species, text)
        .slice(0, 400)
        .map((s) => s.scientificName);
      const local = await photosForSpecies(app.db, names, text);
      if (mine !== seq.current) return;
      setFound(local);
      if (!app.api) return;
      setHubBusy(true);
      const q = encodeURIComponent(text);
      try {
        const quick = await app.api.get<{ items: GridPhoto[] }>(`/gallery/search?q=${q}&quick=1`);
        if (mine !== seq.current) return;
        const have = new Set(local.map((p) => p.photoId));
        setFound([...local, ...quick.items.filter((p) => !have.has(p.photoId))]);
        // Like the desktop, follow the quick answer with the full search, which adds picture
        // matching ("in flight", "in snow"); its ranking leads, saved-only matches follow.
        const full = await app.api.get<{ items: GridPhoto[] }>(`/gallery/search?q=${q}`);
        if (mine !== seq.current) return;
        const ranked = new Set(full.items.map((p) => p.photoId));
        setFound([...full.items, ...local.filter((p) => !ranked.has(p.photoId))]);
      } catch {
        // offline or refused: the saved matches stand
      } finally {
        if (mine === seq.current) setHubBusy(false);
      }
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
    // Not on a sync: an open search keeps its results until the person changes it.
  }, [query, app.db, app.api, app.smart]);

  const empty = loaded && photos.length === 0 && !query && !filtering;
  // With photos, the title and buttons are drawn over them (GalleryHeader), not in the native bar.
  // Photos behind the title: white status text, as in Photos.
  const continuousNow = !found && !searchOpen && gridContinuous(view);
  const lightBar = (continuousNow || !atTop) && !empty;
  useHeader({ title: t("tabs.gallery"), noAccount: !empty, options: { headerShown: empty } });
  // Native tabs take the status bar from the root stack's Tabs screen, not from this tab's own stack, so the
  // Gallery sets it there while it is in front and hands it back when it leaves.
  const barStyle = lightBar || appearance === "dark" ? "light" : "dark";
  useFocusEffect(
    useCallback(() => {
      const root = nav.getParent?.()?.getParent();
      root?.setOptions({ statusBarStyle: barStyle });
      return () => root?.setOptions({ statusBarStyle: undefined });
    }, [nav, barStyle]),
  );

  const shown: (ShapedPhoto | GridPhoto)[] = found ?? photos;
  const open = (index: number) => nav.navigate("Viewer", { ids: shown.map((p) => p.photoId), index });
  const pinch = useGridPinch(view, update);

  if (empty) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.canvas, justifyContent: "center" }}>
        <EmptyState
          icon="gallery"
          title={t("gallery.emptyTitle")}
          line={t(app.mode === "paired" ? "gallery.emptyPaired" : "gallery.empty")}
          action={
            app.mode === "paired" ? undefined : { label: t("welcome.connect"), onPress: () => nav.navigate("Connect") }
          }
        />
      </View>
    );
  }

  const preparing = smartStatus.phase === "downloading" || smartStatus.phase === "syncing";
  const meta = found
    ? hubBusy
      ? t(onPhone || app.smart.ready ? "gallery.searchingPhone" : "gallery.alsoSearching")
      : onPhone
        ? t("gallery.matches", { n: found.length })
        : preparing && app.mode === "paired"
          ? t("gallery.smartPreparing")
          : !app.api || !app.sync.reachable
            ? t("gallery.savedMatches")
            : t("gallery.matches", { n: found.length })
    : filtering
      ? t("gallery.photosFiltered", { n: photos.length })
      : facets?.total
        ? t("gallery.photoCount", { n: facets.total })
        : null;
  const partLabel = (p: SearchPart) => {
    const label = p.kind === "background" ? t("gallery.searchPart.background", { label: p.label }) : p.label;
    return p.exact ? label : t("gallery.searchPart.probably", { label });
  };
  const chips =
    found && onPhone && parts.length >= 2 ? (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {parts.map((p, i) => (
          <Chip
            key={`${i}:${p.text}`}
            label={partLabel(p)}
            removeLabel={t("gallery.searchPart.remove", { label: partLabel(p) })}
            onRemove={() => setQuery(removeSearchPart(query, p))}
          />
        ))}
      </View>
    ) : null;

  // Photos run up behind the title, as in Photos, unless the grid opens on a month heading or a search
  // message, which would sit under it; those start below the title and scroll up behind it.
  const continuous = !found && !searchOpen && gridContinuous(view);
  const onPhotos = continuous || !atTop;

  return (
    <View style={{ flex: 1, backgroundColor: colors.canvas }}>
      <PhotoGrid
        photos={shown}
        byMonth={!found}
        continuous={seamless(view)}
        columns={found ? searchColumns : view.columns}
        aspect={view.aspect && !found}
        places={facets?.places}
        onOpen={open}
        onPinch={found ? setSearchColumns : pinch}
        header={
          filtering && !found ? (
            <View style={{ paddingHorizontal: 20, paddingVertical: 4, alignItems: "flex-end" }}>
              <Button variant="plain" compact label={t("collection.clearFilters")} onPress={clearGalleryFilters} />
            </View>
          ) : undefined
        }
        topInset={continuous ? insets.top : overlay}
        onAtTop={setAtTop}
        // The month at the top of the view, under the title; headings scroll with their rows.
        onVisible={(first) => headerRef.current?.setMonth(monthTitle(t, monthOf(first.takenAt)))}
        onRefresh={app.mode === "paired" ? () => void app.sync.run() : undefined}
        refreshing={app.sync.syncing}
        empty={
          found ? (
            <EmptyState icon="search" title={t("gallery.noResults", { query: query.trim() })} />
          ) : filtering ? (
            <EmptyState icon="gallery" title={t("gallery.nothingHere")} />
          ) : undefined
        }
      />
      <GalleryHeader
        ref={headerRef}
        title={t("tabs.gallery")}
        subtitle={meta}
        showMonth={!found && !atTop}
        onPhotos={onPhotos}
        searching={searchOpen}
        query={query}
        onQuery={setQuery}
        onSearch={setSearchOpen}
        below={chips}
        filtersOn={galleryFilterCount(view)}
        onFilters={() => nav.navigate("Filters", { scope: "gallery" })}
        viewMenu={photoViewMenu(t, view, update)}
        onHeight={setOverlay}
      />
    </View>
  );
}
