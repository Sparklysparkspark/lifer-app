import { useEffect, useState } from "react";
import { useApp } from "../../app/AppContext";
import { referenceId } from "../../media/cache";
import { getMeta, setMeta } from "../../store/meta";

export interface SpeciesAbout {
  description: string | null;
  descriptionCredit: string | null;
  /** 52 weeks of records, or null without data. */
  weeklyFrequency: number[] | null;
  regionName: string | null;
}

/** The desktop's description and weekly chart for a species, kept for offline and refreshed when the hub answers. */
export function useSpeciesAbout(scientificName: string, hubRegionId: string | null): SpeciesAbout | null {
  const { db, api } = useApp();
  const [about, setAbout] = useState<SpeciesAbout | null>(null);
  useEffect(() => {
    let alive = true;
    const slug = referenceId(scientificName).slice(4);
    const key = `about.${slug}.${hubRegionId ?? ""}`;
    setAbout(null);
    void (async () => {
      const kept = await getMeta<SpeciesAbout>(db, key);
      if (kept && alive) setAbout(kept);
      if (!api) return;
      try {
        const r = await api.get<SpeciesAbout>(
          `/companion/v1/species/${slug}/about${hubRegionId ? `?region=${hubRegionId}` : ""}`,
        );
        const next: SpeciesAbout = {
          description: r.description ?? null,
          descriptionCredit: r.descriptionCredit ?? null,
          weeklyFrequency: r.weeklyFrequency?.length === 52 ? r.weeklyFrequency : null,
          regionName: r.regionName ?? null,
        };
        await setMeta(db, key, next);
        if (alive) setAbout(next);
      } catch {
        // An older hub or not reachable: whatever was kept stands.
      }
    })();
    return () => {
      alive = false;
    };
  }, [db, api, scientificName, hubRegionId]);
  return about;
}
