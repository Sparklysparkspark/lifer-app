import { useEffect, useState } from "react";
import { useApp } from "../app/AppContext";
import { galleryReferenceId, referenceId } from "../media/cache";
import { getMeta, setMeta } from "../store/meta";

export { referenceId };

/** The credit and licence line the desktop shows under a reference photo, kept for offline. Null when none or not known yet. */
export function useReferenceCredit(scientificName: string, on: boolean): string | null {
  const { db, api } = useApp();
  const [line, setLine] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return setLine(null);
    let alive = true;
    const slug = referenceId(scientificName).slice(4);
    const key = `refcredit.${slug}`;
    void (async () => {
      const kept = await getMeta<string>(db, key);
      if (kept && alive) setLine(kept);
      if (kept || !api) return;
      try {
        const r = await api.get<{ credit: string | null; license: string | null }>(`/companion/v1/reference/${slug}`);
        const text = [r.credit, r.license].filter(Boolean).join(", ");
        if (text) {
          await setMeta(db, key, text);
          if (alive) setLine(text);
        }
      } catch {
        // No reference photo on the hub, or not reachable: no credit line.
      }
    })();
    return () => {
      alive = false;
    };
  }, [db, api, scientificName, on]);
  return line;
}

export interface ReferenceGallery {
  ids: string[];
  focus: Record<string, { x: number; y: number }>;
  /** The photographer credit each licence asks for, by id; absent from an older copy. */
  credits?: Record<string, string>;
}

/** A species' reference photos after the main one (the desktop's species gallery), kept for offline. */
export function useReferenceGallery(scientificName: string, on: boolean): ReferenceGallery {
  const { db, api } = useApp();
  const [gallery, setGallery] = useState<ReferenceGallery>({ ids: [], focus: {} });
  useEffect(() => {
    if (!on) return setGallery({ ids: [], focus: {} });
    let alive = true;
    const slug = referenceId(scientificName).slice(4);
    const key = `refgallery.${slug}`;
    void (async () => {
      const kept = await getMeta<ReferenceGallery>(db, key);
      if (kept && alive) setGallery(kept);
      if (!api) return;
      try {
        const r = await api.get<{
          gallery?: { id: string; credit?: string | null; focalX: number | null; focalY: number | null }[];
        }>(`/companion/v1/reference/${slug}`);
        const next: ReferenceGallery = { ids: [], focus: {}, credits: {} };
        for (const g of r.gallery ?? []) {
          const id = galleryReferenceId(g.id);
          next.ids.push(id);
          if (g.credit) next.credits![id] = g.credit;
          if (g.focalX != null && g.focalY != null) next.focus[id] = { x: g.focalX, y: g.focalY };
        }
        await setMeta(db, key, next);
        if (alive) setGallery(next);
      } catch {
        // An older hub or not reachable: the main reference photo alone.
      }
    })();
    return () => {
      alive = false;
    };
  }, [db, api, scientificName, on]);
  return gallery;
}
