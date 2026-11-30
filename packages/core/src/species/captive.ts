// Zoo, aquarium and pet photos. Matching offers a region's own species; animals kept in captivity
// (captiveSpecies.json, from iNaturalist's captive records) are offered too wherever the photo was
// taken, weighted by how captive the photo's scene looks. Pets (pets.ts) are offered at full weight
// everywhere.
import type { Pool, PoolClient } from "pg";
import captiveList from "./captiveSpecies.json" with { type: "json" };
import { PET_SCIENTIFIC_NAMES } from "./pets.js";
import { promiseMemo } from "../lib/promiseMemo.js";
import { embedTextVectors, isTextModelDownloaded } from "./textEmbedding.js";

export type Kept = "pet" | "captive";

const CAPTIVE_TAXON_IDS = (captiveList.species as Array<[number, string, number]>).map(([id]) => id);
const keptMemo = promiseMemo<"all", Map<string, Kept>>(6 * 60 * 60_000);

/** Catalog species kept as pets or in zoos and aquariums, by species id. */
export function keptSpecies(pool: Pool | PoolClient): Promise<Map<string, Kept>> {
  return keptMemo.get("all", async () => {
    const res = await pool.query<{ id: string; pet: boolean }>(
      `SELECT id, scientific_name = ANY($2::text[]) AS pet FROM species
        WHERE NOT is_other_taxa AND (inat_taxon_id = ANY($1::int[]) OR scientific_name = ANY($2::text[]))`,
      [CAPTIVE_TAXON_IDS, PET_SCIENTIFIC_NAMES],
    );
    return new Map(res.rows.map((r) => [r.id, r.pet ? "pet" : "captive"]));
  });
}

export function clearKeptSpecies(): void {
  keptMemo.entries.clear();
}

// Scenes read from the whole photo with CLIP: the best captive description against the best wild one.
const CAPTIVE_SCENES = [
  "an animal in a zoo enclosure",
  "an animal behind glass at a zoo",
  "fish in an aquarium tank",
  "a fish tank with gravel and plants",
  "a pet at home indoors",
  "an animal in a cage",
  "a pet reptile in a terrarium",
  "a dog on a leash",
  "a cat on a sofa",
  "a public aquarium exhibit",
  "an animal at the zoo",
  "a pet bird in a cage",
  "a pet in a person's hands",
];
const WILD_SCENES = [
  "a wild animal in its natural habitat",
  "a wildlife photo taken in nature",
  "an underwater photo of fish on a coral reef",
  "a bird in the wild",
  "fish swimming in the open ocean",
  "an animal in the forest",
  "an animal in tall grass",
  "a bird perched on a branch",
  "a bird flying in the sky",
  "an animal in the desert",
  "a lizard on a rock",
];

let sceneVectors: Promise<{ captive: Float32Array[]; wild: Float32Array[] }> | null = null;
function scenes() {
  sceneVectors ??= embedTextVectors([...CAPTIVE_SCENES, ...WILD_SCENES], "background").then(
    (v) => ({ captive: v.slice(0, CAPTIVE_SCENES.length), wild: v.slice(CAPTIVE_SCENES.length) }),
    (err) => {
      sceneVectors = null;
      throw err;
    },
  );
  return sceneVectors;
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

/** How captive a photo looks, from its whole-photo CLIP vector: above 0 leans zoo, aquarium or home,
 *  below 0 leans wild. Null without the text model. */
export async function captiveScene(clipWhole: ArrayLike<number> | null | undefined): Promise<number | null> {
  if (!clipWhole || !isTextModelDownloaded()) return null;
  const { captive, wild } = await scenes().catch(() => ({ captive: [], wild: [] }));
  if (captive.length === 0) return null;
  return Math.max(...captive.map((t) => dot(clipWhole, t))) - Math.max(...wild.map((t) => dot(clipWhole, t)));
}

// The weight a captive species not on the region's list gets, from the photo's scene. Near 0, or no
// scene, gives neutral, like an unusual sighting; a clearly captive scene full weight, a wild one less.
// Tested on zoo, aquarium and pet photos in 8 countries: what else was shot on the same outing
// didn't help beyond the scene (native and exotic look-alikes in one zoo), so it isn't used.
export const CAPTIVE_WEIGHTS = { wild: 0.75, neutral: 0.9, captive: 1, wildAt: -0.03, captiveAt: 0.02 };

export function captiveWeight(scene: number | null, w = CAPTIVE_WEIGHTS): number {
  const evidence = scene ?? 0;
  if (evidence >= 0) return w.neutral + (w.captive - w.neutral) * Math.min(1, evidence / w.captiveAt);
  return w.neutral + (w.wild - w.neutral) * Math.min(1, evidence / w.wildAt);
}
