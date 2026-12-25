import { useEffect, useRef, useState } from "react";
import { api, apiPath } from "../../api/client";
import { withViewMode } from "../../api/viewMode";
import { useLatest } from "../../hooks/useLatest";
import { useToast } from "../../hooks/useToast";
import { errorMessage } from "../../lib/errorMessage";
import { appendNew, describeSearchReading, galleryParams, type SearchPart } from "./galleryHelpers";
import type { GalleryItem, GalleryQuery } from "./types";
import { ignore } from "../../lib/ignore";
import { onAccountReset } from "../../lib/resource";

// The plain listing loads in pages as you scroll; catch-up loads (select all, keep place on a
// reload) use the server's largest page.
const PAGE_SIZE = 200;
const CATCH_UP_PAGE_SIZE = 500;

// The first page of each plain listing, so coming back to the Gallery or Map draws at once while
// it reloads. Searches aren't kept: they answer in two passes and are rarely revisited as-is.
const FIRST_PAGES_MAX = 20;
const firstPages = new Map<string, { items: GalleryItem[]; nextCursor: string | null; total: number | null }>();
onAccountReset(() => firstPages.clear());

function listingParams(query: GalleryQuery, allVersions = false): URLSearchParams {
  const params = galleryParams(query);
  if (query.sortBy !== "newest") params.set("sort", query.sortBy);
  if (allVersions) params.set("allVersions", "1");
  // A jump only means something newest first, and a search is ranked instead.
  if (query.startAt && query.sortBy === "newest" && !query.searchQuery) params.set("startAt", query.startAt);
  return params;
}

// A listing's key in firstPages: each view keeps its own.
const listingKey = (params: URLSearchParams) => withViewMode(`/gallery?${params}`);

// Select all and downloads act on photos, never on the versions listed beside them.
function photoParams(params: URLSearchParams | null): URLSearchParams {
  const photos = new URLSearchParams(params ?? undefined);
  photos.delete("allVersions");
  return photos;
}

function fetchPage(params: URLSearchParams, cursor: string, limit: number, signal: AbortSignal) {
  const pageParams = new URLSearchParams(params);
  pageParams.set("limit", String(limit));
  pageParams.set("cursor", cursor);
  return api.get(apiPath("/gallery", {}, pageParams), { signal });
}

// The photos for the current query: the paged listing, or a search's two passes. A new query
// cancels whatever the last one still had in flight, so a slow old answer can't land on top.
export function useGalleryListing({
  query,
  groupBy,
  lightboxIndex,
  allVersions = false,
}: {
  query: GalleryQuery;
  /** Every version of a photo listed as its own item (the View menu's choice). */
  allVersions?: boolean;
  /** Re-checks the scroll sentinel, which moves when the grid regroups. */
  groupBy: string;
  /** Paging through the lightbox reaches the end of what's loaded before the grid does. */
  lightboxIndex: number | null;
}) {
  const toast = useToast();
  const {
    searchQuery,
    onlyHidden,
    ratingMin,
    ratingMax,
    unrated,
    animalsMin,
    animalsMax,
    onlyFeatured,
    notOnInat,
    missingDate,
    missingCoordinates,
    shotActions,
    shotFramings,
    tiers,
    tierRegionId,
    selectedTaxa,
    rawFiles,
    editedRaw,
    mediaFilter,
    dateFrom,
    dateTo,
    regionIds,
    tags,
    places,
    appearance,
    bbox,
    scopeTripId,
    scopeAlbumId,
    similarTo,
    folders,
    startAt,
    sortBy,
  } = query;
  const [kept] = useState(() =>
    searchQuery ? undefined : firstPages.get(listingKey(listingParams(query, allVersions))),
  );
  const [items, setItems] = useState<GalleryItem[] | null>(kept?.items ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Null once the plain listing is fully loaded (and always for a search, which answers at once).
  const [nextCursor, setNextCursor] = useState<string | null>(kept?.nextCursor ?? null);
  // Every photo the plain listing's filters match, loaded or not.
  const [total, setTotal] = useState<number | null>(kept?.total ?? null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const [selectingAll, setSelectingAll] = useState(false);
  // Read by requests and the scroll observer, which outlive the render that started them.
  const itemsRef = useLatest(items);
  const nextCursorRef = useLatest(nextCursor);
  const loadingMoreRef = useRef(false);
  // The listing's filters and sort, resent unchanged with every cursor (the cursor encodes the sort).
  const listingParamsRef = useRef<URLSearchParams | null>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  // How the server read the current search, shown next to the result count.
  const [searchReading, setSearchReading] = useState<string | null>(null);
  // The parts a long search was split into, shown as removable tokens.
  const [searchParts, setSearchParts] = useState<SearchPart[]>([]);
  const [searching, setSearching] = useState(false);
  const requestAbortRef = useRef<AbortController | null>(null);
  // The listing the shown items belong to, kept in firstPages with every change (more pages,
  // edits) so coming back never shows a removed photo. Null while a new listing loads.
  const [shownKey, setShownKey] = useState<string | null>(kept ? listingKey(listingParams(query, allVersions)) : null);
  useEffect(() => {
    const key = shownKey;
    if (!key || !items) return;
    firstPages.delete(key);
    firstPages.set(key, { items, nextCursor, total });
    if (firstPages.size > FIRST_PAGES_MAX) firstPages.delete(firstPages.keys().next().value!);
  }, [shownKey, items, nextCursor, total]);

  // What a new load clears before its requests go out: called while rendering when the filters
  // change (below), and by load() for a reload after an edit.
  function resetForLoad() {
    setShownKey(null);
    setLoadingMore(false);
    setLoadMoreError(false);
    setLoadError(null);
    if (searchQuery) {
      setNextCursor(null);
      setTotal(null);
      setSearching(true);
    } else {
      setSearching(false);
    }
  }

  // keepLoaded: a refresh after an edit reloads as many photos as were showing, so the grid
  // doesn't jump back to the first page.
  function fetchGallery(opts?: { keepLoaded?: boolean }) {
    const keepCount = opts?.keepLoaded ? (itemsRef.current?.length ?? 0) : 0;
    // Cancel the previous request (and any page still loading) so a slow older response can't
    // overwrite a newer one.
    requestAbortRef.current?.abort();
    const controller = new AbortController();
    requestAbortRef.current = controller;
    loadingMoreRef.current = false;

    const params = searchQuery ? galleryParams(query) : listingParams(query, allVersions);

    const fail = (err: unknown) => {
      if (controller.signal.aborted) return;
      setLoadError(errorMessage(err, searchQuery ? "Search failed" : "Couldn't load your photos"));
      setSearching(false);
    };

    if (searchQuery) {
      listingParamsRef.current = null;
      // Two passes sent together: a quick one (names, places, dates) shows first, then the full one with
      // picture matching replaces it. A quick pass with nothing reliable leaves current results up.
      let fullArrived = false;
      const quickParams = new URLSearchParams(params);
      quickParams.set("quick", "1");
      api
        .get(apiPath("/gallery/search", {}, quickParams), { signal: controller.signal })
        .then((res) => {
          if (fullArrived) return;
          if (!res.pending || res.items.length > 0) setItems(res.items);
          setSearchReading(describeSearchReading(res.interpretation));
          setSearchParts(res.interpretation?.parts ?? []);
          if (!res.pending) {
            // Nothing about the picture to match: this is already the whole answer.
            fullArrived = true;
            controller.abort();
            setSearching(false);
          }
        })
        // The full pass reports failures.
        .catch(ignore("Quick search pass failed"));
      api
        .get(apiPath("/gallery/search", {}, params), { signal: controller.signal })
        .then((res) => {
          fullArrived = true;
          setItems(res.items);
          setSearchReading(describeSearchReading(res.interpretation));
          setSearchParts(res.interpretation?.parts ?? []);
          setSearching(false);
        })
        .catch(fail);
      return;
    }

    listingParamsRef.current = params;
    const key = listingKey(params);
    const pageParams = new URLSearchParams(params);
    pageParams.set("limit", String(keepCount > PAGE_SIZE ? CATCH_UP_PAGE_SIZE : PAGE_SIZE));
    api
      .get(apiPath("/gallery", {}, pageParams), { signal: controller.signal })
      .then(async (res) => {
        let loaded = res.items;
        let cursor = res.nextCursor;
        while (cursor && loaded.length < keepCount) {
          const page = await fetchPage(params, cursor, CATCH_UP_PAGE_SIZE, controller.signal);
          loaded = appendNew(loaded, page.items);
          cursor = page.nextCursor;
        }
        if (controller.signal.aborted) return;
        setShownKey(key);
        setItems(loaded);
        setNextCursor(cursor ?? null);
        setTotal(res.total ?? null);
      })
      .catch(fail);
  }

  function load(opts?: { keepLoaded?: boolean }) {
    resetForLoad();
    fetchGallery(opts);
  }

  // Next page of the plain listing, from the scroll sentinel or the lightbox nearing the end.
  function loadMore() {
    const cursor = nextCursorRef.current;
    const params = listingParamsRef.current;
    const controller = requestAbortRef.current;
    if (!cursor || !params || !controller || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setLoadMoreError(false);
    fetchPage(params, cursor, PAGE_SIZE, controller.signal)
      .then((page) => {
        // Superseded by a reload, or a select-all already loaded past this cursor.
        if (controller.signal.aborted || nextCursorRef.current !== cursor) return;
        setItems((prev) => appendNew(prev ?? [], page.items));
        setNextCursor(page.nextCursor ?? null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadMoreError(true);
      })
      .finally(() => {
        if (requestAbortRef.current === controller) {
          loadingMoreRef.current = false;
          setLoadingMore(false);
        }
      });
  }
  const loadMoreRef = useLatest(loadMore);

  // Video, RAW and located capture ids from the last select all, for selected photos not loaded yet.
  const [selectAllMeta, setSelectAllMeta] = useState<{
    video: Set<string>;
    raw: Set<string>;
    located: Set<string>;
  } | null>(null);

  // Select all means every photo matching the filters. Unloaded pages are fetched as ids only:
  // loading and mounting every full item is what made this slow on large libraries.
  async function selectAll(select: (captureIds: Set<string>) => void) {
    const controller = requestAbortRef.current;
    const params = listingParamsRef.current;
    if (nextCursorRef.current && params && controller) {
      setSelectingAll(true);
      try {
        const res = await api.get(apiPath("/gallery/ids", {}, photoParams(params)), { signal: controller.signal });
        if (controller.signal.aborted) return;
        setSelectAllMeta({
          video: new Set(res.videoCaptureIds),
          raw: new Set(res.rawCaptureIds),
          located: new Set(res.locatedCaptureIds),
        });
        select(new Set(res.captureIds));
      } catch (err) {
        if (!controller.signal.aborted) toast.error(errorMessage(err, "Couldn't select every photo"));
      } finally {
        setSelectingAll(false);
      }
      return;
    }
    setSelectAllMeta(null);
    select(new Set((itemsRef.current ?? []).flatMap((it) => (it.version ? [] : [it.captureId]))));
  }
  // Each matching photo's original, for downloading selected photos that aren't loaded yet.
  async function fetchOriginals() {
    const params = photoParams(listingParamsRef.current);
    params.set("originals", "true");
    return (await api.get(apiPath("/gallery/ids", {}, params))).originals ?? [];
  }
  const loadRef = useLatest(load);
  const fetchGalleryRef = useLatest(fetchGallery);

  // A filter change clears the old results' state in the same render; the effect then sends the
  // requests. Compared one by one like an effect's dependencies, so a new but equal Set counts.
  const filters = [
    onlyHidden,
    ratingMin,
    ratingMax,
    unrated,
    animalsMin,
    animalsMax,
    onlyFeatured,
    notOnInat,
    missingDate,
    missingCoordinates,
    shotActions,
    shotFramings,
    tiers,
    tierRegionId,
    searchQuery,
    selectedTaxa,
    rawFiles,
    editedRaw,
    mediaFilter,
    dateFrom,
    dateTo,
    regionIds,
    tags,
    places,
    appearance,
    bbox,
    scopeTripId,
    scopeAlbumId,
    similarTo,
    folders,
    startAt,
    sortBy,
    allVersions,
  ];
  const [loadedFilters, setLoadedFilters] = useState<unknown[] | null>(null);
  if (!loadedFilters || filters.some((value, i) => !Object.is(value, loadedFilters[i]))) {
    setLoadedFilters(filters);
    resetForLoad();
  }
  useEffect(
    () => fetchGalleryRef.current(),
    // The filters are what trigger a load; the latest fetchGallery reads them itself.
    [
      fetchGalleryRef,
      onlyHidden,
      ratingMin,
      ratingMax,
      unrated,
      animalsMin,
      animalsMax,
      onlyFeatured,
      notOnInat,
      missingDate,
      missingCoordinates,
      shotActions,
      shotFramings,
      tiers,
      tierRegionId,
      searchQuery,
      selectedTaxa,
      rawFiles,
      editedRaw,
      mediaFilter,
      dateFrom,
      dateTo,
      regionIds,
      tags,
      places,
      appearance,
      bbox,
      scopeTripId,
      scopeAlbumId,
      similarTo,
      folders,
      startAt,
      sortBy,
      allVersions,
    ],
  );
  useEffect(() => () => requestAbortRef.current?.abort(), []);

  // Re-observed after each page: on a tall screen the sentinel can still be in view, and an
  // observer only fires on a change, so it would otherwise stall.
  const itemCount = items?.length ?? 0;
  useEffect(() => {
    if (!nextCursor || loadingMore || loadMoreError) return;
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) loadMoreRef.current();
      },
      { rootMargin: "1200px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [nextCursor, loadingMore, loadMoreError, itemCount, groupBy, loadMoreRef]);

  useEffect(() => {
    if (lightboxIndex !== null && nextCursor && lightboxIndex >= itemCount - 5) loadMoreRef.current();
  }, [lightboxIndex, itemCount, nextCursor, loadMoreRef]);

  return {
    items,
    setItems,
    setTotal,
    loadError,
    nextCursor,
    total,
    loadMoreError,
    searching,
    searchReading,
    searchParts: searchQuery ? searchParts : [],
    selectingAll,
    sentinelRef,
    loadMoreRef,
    load,
    loadRef,
    selectAll,
    selectAllMeta,
    fetchOriginals,
  };
}
