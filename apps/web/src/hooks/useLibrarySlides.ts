// A page's own photo slides (Stats, Year in Review) given the standard library controls: rating,
// Correct the ID, appearance, tags, location and the ⋯ menu, as on the map, albums and trips.
// Each slide's photo is looked up in the Gallery; one that isn't the user's stays as it was.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, apiPath } from "../api/client";
import type { LightboxSlide } from "../components/Lightbox";
import { errorMessage } from "../lib/errorMessage";
import { librarySlide } from "../lib/librarySlide";
import { useSpeciesName } from "../lib/speciesName";
import type { GalleryItem } from "../pages/gallery/types";
import { useLatest } from "./useLatest";
import { useReassignCapture } from "./usePhotoEdits";
import { useToast } from "./useToast";

// shortcut: looks up the first 500 photos (the Gallery's page cap), page it if a set ever runs longer.
const LOOKUP_MAX = 500;

/** `slides[i]` shows `photoIds[i]`. `onChanged` refreshes the page after an edit. */
export function useLibrarySlides(photoIds: readonly string[], slides: LightboxSlide[], onChanged?: () => void) {
  const { t } = useTranslation();
  const toast = useToast();
  const speciesName = useSpeciesName();
  const [items, setItems] = useState<Map<string, GalleryItem>>(new Map());
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  // A catalog photo has no id here and stays as it is.
  const key = photoIds.filter(Boolean).slice(0, LOOKUP_MAX).join(",");

  const load = useCallback(() => {
    // Nothing to look up: the slides stay plain, whatever an earlier lookup found.
    if (!key) return;
    const params = new URLSearchParams({ limit: String(LOOKUP_MAX) });
    for (const id of key.split(",")) params.append("photoId", id);
    api
      .get(apiPath("/gallery", {}, params))
      .then((res) => setItems(new Map(res.items.map((i: GalleryItem) => [i.photoId, i]))))
      // Offline or an older server: the plain slides still show.
      .catch(() => {});
  }, [key]);
  useEffect(load, [load]);

  const changed = useLatest(() => {
    load();
    onChanged?.();
  });
  const reassign = useReassignCapture(() => changed.current());
  const actions = useLatest({
    rate: (captureId: string, rating: number | null) => {
      actions.current.patch(captureId, { qualityRating: rating });
      api
        .patch(apiPath("/captures/{id}/rating", { id: captureId }), { rating })
        .then(() => onChanged?.())
        .catch((err) => toast.error(errorMessage(err, t("gallery.map.rateFailed"))));
    },
    // The viewer saves appearance itself; this keeps the shown copy in step.
    patch: (captureId: string, changes: Partial<GalleryItem>) =>
      setItems((prev) => new Map([...prev].map(([k, i]) => [k, i.captureId === captureId ? { ...i, ...changes } : i]))),
    tag: (captureId: string, tags: string[]) => {
      actions.current.patch(captureId, { tags });
      api
        .patch(apiPath("/captures/{id}/tags", { id: captureId }), { tags })
        .catch((err) => toast.error(errorMessage(err, t("gallery.edits.tagsFailed"))));
    },
    deleted: (captureId: string) => {
      const photoId = [...items.values()].find((i) => i.captureId === captureId)?.photoId;
      if (photoId) setRemoved((prev) => new Set(prev).add(photoId));
      onChanged?.();
    },
  });

  return useMemo(
    () =>
      photoIds.flatMap((id, n) => {
        if (removed.has(id)) return [];
        const item = items.get(id);
        if (!item) return slides[n] ? [slides[n]] : [];
        return [
          {
            ...librarySlide(item, slides[n]?.caption ?? speciesName(item), {
              rate: (captureId, rating) => actions.current.rate(captureId, rating),
              reassign: (captureId, from, to) => void reassign(captureId, from, to),
              changed: () => changed.current(),
              deleted: (captureId) => actions.current.deleted(captureId),
            }),
            tags: item.tags,
            onTagsChange: (tags: string[]) => actions.current.tag(item.captureId, tags),
            appearance: item,
            onAppearanceChange: (changes: Partial<GalleryItem>) => actions.current.patch(item.captureId, changes),
          },
        ];
      }),
    // reassign is rebuilt each render; it only reads the latest `changed`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [photoIds, slides, items, removed, speciesName, actions, changed],
  );
}
