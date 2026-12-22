// Breed groups for the Domestic Dog and Domestic Cat photo grid (SpeciesBreeds.tsx has the parts
// on screen).
import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MIXED_BREED, type BreedKind } from "@lifer/shared";
import { api, apiPath, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";

export type Breeds = ApiResponse<"/species/{id}/breeds"> & { kind: BreedKind };

/** Sets one breed on photos (null: back to Lifer's guess). Throws on failure. */
// The API's cap on photos per request.
const SAVE_CHUNK = 5000;

export async function saveBreed(speciesId: string, captureIds: string[], breed: string | null) {
  for (let i = 0; i < captureIds.length; i += SAVE_CHUNK)
    await api.put(apiPath("/species/{id}/breeds/photos", { id: speciesId }), {
      captureIds: captureIds.slice(i, i + SAVE_CHUNK),
      breed,
    });
}

type Group<T> = {
  key: string;
  label: string;
  entries: Array<{ item: T; i: number }>;
  collapsed: boolean;
  onToggle: () => void;
  action?: ReactNode;
};

/** PhotoGrid groups, one per breed (set and suggested photos together), then Mixed breed, then
 *  photos with no breed yet. A group with suggestions offers to confirm them. */
export function useBreedGroups<T extends { id: string }>(
  items: T[],
  breeds: Breeds | null,
  onConfirm: (breed: string, captureIds: string[]) => void,
): Group<T>[] | null {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  return useMemo(() => {
    if (!breeds?.enabled) return null;
    const nameOf = (breed: string) => (breed === MIXED_BREED ? t("species.breeds.mixed") : breed);
    const of = new Map(breeds.photos.map((p) => [p.captureId, p]));
    const byBreed = new Map<string, Array<{ item: T; i: number }>>();
    items.forEach((item, i) => {
      const key = of.get(item.id)?.breed ?? "";
      const list = byBreed.get(key);
      if (list) list.push({ item, i });
      else byBreed.set(key, [{ item, i }]);
    });
    const rank = (key: string) => (key === "" ? 2 : key === MIXED_BREED ? 1 : 0);
    const keys = [...byBreed.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    return keys.map((key) => {
      const entries = byBreed.get(key)!;
      const suggested = entries.filter((e) => of.get(e.item.id)?.suggested).map((e) => e.item.id);
      return {
        key: key || "none",
        label: !key
          ? t("species.breeds.noBreed")
          : suggested.length > 0
            ? t("species.breeds.groupSuggested", { breed: nameOf(key), count: suggested.length })
            : nameOf(key),
        entries,
        collapsed: collapsed.has(key),
        onToggle: () =>
          setCollapsed((prev) => {
            const next = new Set(prev);
            if (!next.delete(key)) next.add(key);
            return next;
          }),
        action:
          key && suggested.length > 0 ? (
            <Button variant="link" size="sm" onClick={() => onConfirm(key, suggested)} className="shrink-0">
              {t("species.breeds.confirm", { count: suggested.length })}
            </Button>
          ) : undefined,
      };
    });
  }, [items, breeds, collapsed, onConfirm, t]);
}
