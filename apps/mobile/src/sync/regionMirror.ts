// A paired phone keeps the hub's installed region packs as its own checklists, with no choosing:
// new ones are fetched, changed ones refreshed, and ones removed on the hub removed here. A province or
// group the person picked in the region picker is kept the same way while the hub still lists it in its tree.
import type { Db } from "../store/db";
import { deleteMeta, getMeta, setMeta } from "../store/meta";
import {
  hubChecklistSpecies,
  listRegions,
  regionKeyForHub,
  removeRegion,
  saveRegion,
  type HubChecklist,
} from "../store/regions";
import type { Preferences, SyncApi } from "./engine";
import type { TreeNode } from "./regionTree";

const sigKey = (key: string) => `regionSig.${key}`;
/** Names of the hub's checklists the last sync couldn't fetch, to say so instead of failing quietly. */
export const FAILED_REGIONS_KEY = "regionFailures";

export async function mirrorRegions(
  d: { db: Db; api: SyncApi; now: () => Date; onRegion?: (name: string | null) => void },
  prefs: Preferences,
  tree: TreeNode[] = [],
): Promise<void> {
  const want = prefs.regions.filter((r): r is typeof r & { regionId: string } => !!r.regionId);
  const wantIds = new Set(want.map((r) => r.regionId));
  const listed = new Map(tree.filter((n) => n.speciesCount > 0).map((n) => [n.id, n]));
  const kept = await listRegions(d.db);
  // Picked regions: kept here, not an installed pack, still on the hub's tree.
  const picked = kept.flatMap((r) =>
    r.source === "hub" && r.hubRegionId && !wantIds.has(r.hubRegionId) && listed.has(r.hubRegionId)
      ? [r.hubRegionId]
      : [],
  );
  const keepIds = new Set([...wantIds, ...picked]);
  for (const r of kept) {
    if (r.source === "hub" && r.hubRegionId && !keepIds.has(r.hubRegionId)) {
      await removeRegion(d.db, r.key);
      await deleteMeta(d.db, sigKey(r.key));
    }
  }
  const wanted = [
    ...want.map((r) => ({ regionId: r.regionId, name: r.name, sig: `${r.packIds.join(",")}:${r.speciesCount}` })),
    ...picked.map((id) => ({ regionId: id, name: listed.get(id)!.name, sig: `tree:${listed.get(id)!.speciesCount}` })),
  ];
  const failed: string[] = [];
  for (const r of wanted) {
    const key = regionKeyForHub(r.regionId);
    const sig = r.sig;
    const have = (await listRegions(d.db)).some((x) => x.key === key);
    if (have && (await getMeta<string>(d.db, sigKey(key))) === sig) continue;
    d.onRegion?.(r.name);
    try {
      const list = await d.api.get<HubChecklist>(`/sync/regions/${r.regionId}/checklist`, 60_000);
      await saveRegion(
        d.db,
        { key, name: list.name, source: "hub", hubRegionId: r.regionId, boxes: list.boxes },
        hubChecklistSpecies(list),
        d.now(),
      );
      await setMeta(d.db, sigKey(key), sig);
    } catch {
      // Tried again at the next sync; the rest of this one carries on.
      failed.push(r.name);
    }
  }
  d.onRegion?.(null);
  await setMeta(d.db, FAILED_REGIONS_KEY, failed);
}
