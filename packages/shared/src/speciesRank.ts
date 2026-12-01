// Species ranking: scores candidate species against a photo's vectors. Pure, so the hub and the
// phone rank identically; each side loads its own candidates (the hub from Postgres, the phone
// from its synced reference store).
import { ID_MODEL_VERSION } from "./idModel.js";

// Stored with every CLIP vector so vectors from different models are never compared.
export const EMBEDDING_MODEL_VERSION = "clip-vit-l14-v2";

// People aren't something to log: never on a checklist, in a pack or in the catalog seed's
// checklists, and never suggested (the import screen's not-wildlife check flags them instead).
export const HUMAN_SCIENTIFIC_NAME = "Homo sapiens";

// ---------------------------------------------------------------------------------------------
// Vector spaces
// ---------------------------------------------------------------------------------------------

// Weight of the zero-shot text signal (the photo against "a photo of a {species}"), blended with
// the image-to-image score. It is independent of the photo's background and lighting.
const TEXT_BLEND_WEIGHT = 0.7;

// The top pick is confident only when it beats the runner-up by CONFIDENCE_MARGIN: the margin,
// not the raw blended score, is what separates right from wrong. The floor only guards against
// having no signal at all. Tuned to err toward "not confident" rather than falsely certain.
const CONFIDENCE_FLOOR = 0.4;
const CONFIDENCE_MARGIN = 0.025;

// Which model's vectors a ranking runs on, with that model's own calibration (score ranges
// differ between CLIP and the identification model).
export interface VectorSpace {
  modelVersion: string;
  textModelVersion: string;
  captureTable: "capture_embeddings" | "id_model_capture_embeddings";
  referenceTable: "species_reference_embeddings" | "id_model_reference_embeddings";
  galleryTable: "species_reference_gallery_embeddings" | "id_model_gallery_embeddings";
  textTable: "species_text_embeddings" | "id_model_text_embeddings";
  textWeight: number;
  confidenceFloor: number;
  confidenceMargin: number;
  /** A margin that counts as fully decisive: scales matchPercent and cuts low-relevance alternatives. */
  marginScale: number;
}

// Must match TEXT_MODEL_VERSION in core's textEmbedding.ts (not imported, to keep this file free
// of the text model's transformers.js dependency).
const CLIP_TEXT_MODEL_VERSION = "clip-vit-l14-text-v2";

export const CLIP_SPACE: VectorSpace = {
  modelVersion: EMBEDDING_MODEL_VERSION,
  textModelVersion: CLIP_TEXT_MODEL_VERSION,
  captureTable: "capture_embeddings",
  referenceTable: "species_reference_embeddings",
  galleryTable: "species_reference_gallery_embeddings",
  textTable: "species_text_embeddings",
  textWeight: TEXT_BLEND_WEIGHT,
  confidenceFloor: CONFIDENCE_FLOOR,
  confidenceMargin: CONFIDENCE_MARGIN,
  marginScale: 0.05,
};

// Same meaning as CLIP's constants. This model's blended scores run higher, so the floor is
// higher, and it is still only a no-signal guard.
const ID_CONFIDENCE_FLOOR = 0.6;
const ID_CONFIDENCE_MARGIN = 0.027;
const ID_MARGIN_SCALE = 0.05;

export const ID_SPACE: VectorSpace = {
  modelVersion: ID_MODEL_VERSION,
  textModelVersion: ID_MODEL_VERSION,
  captureTable: "id_model_capture_embeddings",
  referenceTable: "id_model_reference_embeddings",
  galleryTable: "id_model_gallery_embeddings",
  textTable: "id_model_text_embeddings",
  textWeight: 0.7,
  confidenceFloor: ID_CONFIDENCE_FLOOR,
  confidenceMargin: ID_CONFIDENCE_MARGIN,
  marginScale: ID_MARGIN_SCALE,
};

// ---------------------------------------------------------------------------------------------
// Licences
// ---------------------------------------------------------------------------------------------

/** Strips version suffixes like "cc-by-sa-3.0" -> "cc-by-sa" for a stable comparison key. */
export function normalizeLicense(code: string): string {
  return code.toLowerCase().replace(/-\d+(\.\d+)*$/, "");
}

/** Licenses of photos whose vectors count as open: CC0, the Public Domain Mark and CC BY. Share-alike
 *  and non-commercial ones are left out so the open subset can be reused without conditions beyond credit. */
export const OPEN_VECTOR_LICENSES = new Set(["cc0", "pd", "cc-by"]);

export function isOpenVectorLicense(code: string | null | undefined): boolean {
  return code != null && OPEN_VECTOR_LICENSES.has(normalizeLicense(code));
}

// ---------------------------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------------------------

/** A vector, or a function that produces it when the ranking reaches it, so a store can keep
 *  vectors compact (int8) and widen one species' at a time. */
export type LazyVector = ArrayLike<number> | (() => ArrayLike<number>);

export const vectorOf = (v: LazyVector): ArrayLike<number> => (typeof v === "function" ? v() : v);

export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) dot += a[i] * b[i];
  return dot; // both vectors are L2-normalized, so the dot product is the cosine similarity
}

// Soft demotion factors, not exclusions: a correct vagrant or off-season ID still wins when its
// visual match is clearly best; these only break near-ties toward species plausible to encounter.
const VAGRANT_SCORE_FACTOR = 0.88;
const TIER_SCORE_FACTOR: Partial<Record<string, number>> = {
  legendary: 0.94,
  epic: 0.95,
  rare: 0.96,
  uncommon: 0.98,
};
// Below this fraction of a species' peak-month occurrence, the photo's month counts as off-season.
// Relative because seasonality is stored as monthly shares, not raw counts.
const OFF_SEASON_RATIO = 0.05;
const OFF_SEASON_SCORE_FACTOR = 0.94;

const BAT_ORDER = "Chiroptera";

// Matches against your own photos run hot regardless of species, because one library shares a
// camera, processing and compression that the embedding partly keys on. This discount offsets that.
const YOUR_PHOTOS_SCORE_FACTOR = 0.94;

// In open-data rankings, a species with no open reference photo is credited with nearly the best image
// match any listed species got (this quantile of them), so its name decides rather than its missing photo.
const IMAGELESS_QUANTILE = 0.99;

// Field names match SpeciesResult because the frontend treats a suggestion as one.
export interface SpeciesSuggestion {
  id: string;
  common_name: string | null;
  scientific_name: string;
  score: number;
  source: "your_photos" | "reference_photo" | "keyword_tag";
  /** Set only on the top-ranked candidate. Absent on a keyword_tag suggestion, an exact match. */
  confident?: boolean;
  /** 0-100, what the user sees instead of the raw score. Absent on a keyword_tag suggestion. */
  matchPercent?: number;
  /** Only on a top-ranked candidate that isn't confident: the genus (or family) most of the close
   *  candidates share, the likely answer when the species itself is a toss-up. */
  probably?: ProbableGroup;
}

export interface ProbableGroup {
  rank: "genus" | "family";
  /** The scientific name of the genus or family. */
  name: string;
  /** The catalog's taxon class of the top candidate (e.g. "amphibia"), for a noun like "frog". */
  taxonClass: string | null;
}

/** What the ranking reads of a candidate species. */
export interface RankSpecies {
  species_id: string;
  common_name: string | null;
  scientific_name: string;
  ref_embedding: LazyVector | null;
  gallery_embeddings: LazyVector[] | null;
  text_embedding: LazyVector | null;
  ref_license: string | null;
  gallery_licenses: (string | null)[] | null;
  genus?: string | null;
  family?: string | null;
  taxon_class?: string | null;
  taxon_order?: string | null;
}

export interface CandidateEntry<S extends RankSpecies = RankSpecies> {
  species: S;
  is_vagrant: boolean | null;
  local_tier: string | null;
  seasonality: number[] | null;
  /** Offered because it's kept as a pet or in zoos and aquariums, not from the region's list. */
  kept?: "pet" | "captive";
}

export interface OccurrenceContext {
  isVagrant: boolean | null;
  localTier: string | null;
  seasonality: number[] | null;
}

// Everything a species can be matched against: your own photos of it (discounted) and its
// reference and gallery photos. Best match wins. `openOnly` keeps only reference and gallery photos
// under an open licence (isOpenVectorLicense), for rankings other apps receive; the ranking then
// leaves out the tier and seasonality weighting. The requesting user's own photos stay in: they
// are their own data, used locally for them, and never another user's.
export function matchTargets(
  row: {
    your_embeddings: ArrayLike<number>[] | null;
    ref_embedding: LazyVector | null;
    gallery_embeddings: LazyVector[] | null;
    ref_license?: string | null;
    gallery_licenses?: (string | null)[] | null;
  },
  openOnly = false,
): Array<{ embedding: ArrayLike<number>; factor: number; source: SpeciesSuggestion["source"] }> {
  const refs = [
    { embedding: row.ref_embedding, license: row.ref_license },
    ...(row.gallery_embeddings ?? []).map((embedding, i) => ({ embedding, license: row.gallery_licenses?.[i] })),
  ];
  return [
    ...(row.your_embeddings ?? []).map((embedding) => ({
      embedding,
      factor: YOUR_PHOTOS_SCORE_FACTOR,
      source: "your_photos" as const,
    })),
    ...refs
      .filter((r): r is { embedding: LazyVector; license: string | null | undefined } => r.embedding != null)
      .filter((r) => !openOnly || isOpenVectorLicense(r.license))
      .map(({ embedding }) => ({ embedding: vectorOf(embedding), factor: 1, source: "reference_photo" as const })),
  ];
}

/** Blends the image score with the candidate's text-prompt score, or returns the image score
 * when no text vector exists yet. */
function blendWithText(
  imageScore: number,
  embedding: ArrayLike<number>,
  textEmbedding: LazyVector | null,
  textWeight: number,
): number {
  if (!textEmbedding) return imageScore;
  const textScore = cosineSimilarity(embedding, vectorOf(textEmbedding));
  return (1 - textWeight) * imageScore + textWeight * textScore;
}

/** Marks the top candidate `confident` when it clears both the floor and the margin over the
 * runner-up. Mutates in place; expects `scored` sorted descending. */
export function markConfidence(scored: SpeciesSuggestion[], space: VectorSpace): void {
  if (scored.length === 0) return;
  const runnerUpScore = scored[1]?.score ?? -Infinity;
  scored[0].confident =
    scored[0].score >= space.confidenceFloor && scored[0].score - runnerUpScore >= space.confidenceMargin;
}

const DISPLAY_BASE_PERCENT = 50;
const DISPLAY_TOP_PERCENT = 99;

/** Cuts the ranked list at the first item whose raw score trails the top pick's by more than the
 * space's marginScale. Comparing against the winner, not rank position, keeps a close cluster
 * visible even when small cross-platform inference noise reorders it. Expects `scored` sorted
 * descending. */
export function trimLowRelevance(scored: SpeciesSuggestion[], limit: number, space: VectorSpace): SpeciesSuggestion[] {
  if (scored.length === 0) return [];
  const topScore = scored[0].score;
  let cutoff = scored.length;
  for (let i = 1; i < scored.length; i++) {
    if (topScore - scored[i].score >= space.marginScale) {
      cutoff = i;
      break;
    }
  }
  return scored.slice(0, Math.min(limit, cutoff));
}

/** Sets a display-only 0-100 `matchPercent` on every item. The raw blended score isn't a
 * meaningful percentage, so this cascades down the list by each item's margin over the next:
 * a decisive top pick reads high, a toss-up near 50%. Expects `scored` sorted descending. */
export function assignDisplayPercents(scored: SpeciesSuggestion[], space: VectorSpace): void {
  const DISPLAY_MARGIN_SCALE = space.marginScale;
  for (let i = 0; i < scored.length; i++) {
    if (i === 0) {
      // No runner-up means nothing contradicts this pick: treat it as fully decisive.
      const margin = scored.length > 1 ? scored[0].score - scored[1].score : DISPLAY_MARGIN_SCALE;
      const t = Math.min(1, Math.max(0, margin / DISPLAY_MARGIN_SCALE));
      scored[0].matchPercent = Math.round(DISPLAY_BASE_PERCENT + t * (DISPLAY_TOP_PERCENT - DISPLAY_BASE_PERCENT));
      continue;
    }
    const margin = scored[i - 1].score - scored[i].score;
    const t = Math.min(1, Math.max(0, margin / DISPLAY_MARGIN_SCALE));
    // Always step down at least 5 points so two candidates never display as tied.
    const decrement = 5 + t * 40;
    scored[i].matchPercent = Math.max(2, scored[i - 1].matchPercent! - Math.round(decrement));
  }
}

// One combined multiplier, so several weak signals stack while a common species stays at 1.0.
export function occurrenceAdjustment(ctx: OccurrenceContext, takenAt: Date | null): number {
  let factor = 1;
  if (ctx.isVagrant) factor *= VAGRANT_SCORE_FACTOR;
  if (ctx.localTier && TIER_SCORE_FACTOR[ctx.localTier]) factor *= TIER_SCORE_FACTOR[ctx.localTier]!;
  if (takenAt && ctx.seasonality && ctx.seasonality.length === 12) {
    const peak = Math.max(...ctx.seasonality);
    if (peak > 0) {
      const monthShare = ctx.seasonality[takenAt.getUTCMonth()] / peak;
      if (monthShare < OFF_SEASON_RATIO) factor *= OFF_SEASON_SCORE_FACTOR;
    }
  }
  return factor;
}

/** Ranks one photo's vectors against loaded candidates. `yours` maps a species id to the user's
 *  own photo vectors of it. */
export function rankCandidates(
  entries: CandidateEntry[],
  yours: ReadonlyMap<string, ArrayLike<number>[]>,
  embeddings: ArrayLike<number>[],
  limit: number,
  takenAt: Date | null,
  space: VectorSpace,
  excludeSpeciesId: string | null,
  openOnly: boolean,
  tuning: RankingTuning = RANKING_DEFAULTS,
  pinSpeciesId: string | null = null,
  /** The weight of captive species from outside the region's list (core's captive.ts). */
  captiveFactor = 1,
): SpeciesSuggestion[] {
  const scored: SpeciesSuggestion[] = [];
  const bestImageScores: number[] = [];
  const imageless: Array<{ sp: RankSpecies; text: number }> = [];
  for (const entry of entries) {
    const sp = entry.species;
    if (sp.scientific_name === HUMAN_SCIENTIFIC_NAME || sp.species_id === excludeSpeciesId) continue;
    const targets = matchTargets(
      {
        your_embeddings: yours.get(sp.species_id) ?? null,
        ref_embedding: sp.ref_embedding,
        gallery_embeddings: sp.gallery_embeddings,
        ref_license: sp.ref_license,
        gallery_licenses: sp.gallery_licenses,
      },
      openOnly,
    );
    if (targets.length === 0) {
      if (openOnly && sp.text_embedding) {
        const textVector = vectorOf(sp.text_embedding);
        const text = Math.max(...embeddings.map((e) => cosineSimilarity(e, textVector)));
        imageless.push({ sp, text });
      }
      continue;
    }
    const adjustment = openOnly
      ? 1
      : occurrenceAdjustment(
          { isVagrant: entry.is_vagrant, localTier: entry.local_tier, seasonality: entry.seasonality },
          takenAt,
        ) * (entry.kept === "captive" ? captiveFactor : 1);
    let bestScore = -Infinity;
    let bestFrame = embeddings[0];
    let best = targets[0];
    for (const frameEmbedding of embeddings) {
      for (const target of targets) {
        const score = cosineSimilarity(frameEmbedding, target.embedding) * target.factor;
        if (score > bestScore) {
          bestScore = score;
          bestFrame = frameEmbedding;
          best = target;
        }
      }
    }
    bestImageScores.push(bestScore);
    scored.push({
      id: sp.species_id,
      common_name: sp.common_name,
      scientific_name: sp.scientific_name,
      score: blendWithText(bestScore * adjustment, bestFrame, sp.text_embedding, space.textWeight),
      source: best.source,
    });
  }
  // Open data leaves many species with no reference photo at all; rather than drop them, they are judged
  // by name (see IMAGELESS_QUANTILE).
  if (imageless.length && bestImageScores.length) {
    const sorted = bestImageScores.sort((a, b) => a - b);
    const credit = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * IMAGELESS_QUANTILE))];
    for (const { sp, text } of imageless)
      scored.push({
        id: sp.species_id,
        common_name: sp.common_name,
        scientific_name: sp.scientific_name,
        score: (1 - space.textWeight) * credit + space.textWeight * text,
        source: "reference_photo",
      });
  }

  scored.sort((a, b) => b.score - a.score);
  markConfidence(scored, space);
  // Bat species look too alike in photos for a sure species answer; the genus or family can still be.
  if (
    scored[0]?.confident &&
    entries.find((e) => e.species.species_id === scored[0].id)?.species.taxon_order === BAT_ORDER
  )
    scored[0].confident = false;
  assignDisplayPercents(scored, space);
  if (scored[0] && !scored[0].confident) {
    const taxa = new Map(entries.map((e) => [e.species.species_id, e.species]));
    const group = probableGroup(scored, taxa, tuning);
    if (group) scored[0].probably = group;
  }
  const pinned = pinSpeciesId ? scored.find((s) => s.id === pinSpeciesId) : undefined;
  if (!pinned) return trimLowRelevance(scored, limit, space);
  // The others rank, and get their confidence and genus hint, exactly as with it left out.
  const { confident: _, probably: __, ...score } = pinned;
  const rest = rankCandidates(entries, yours, embeddings, limit, takenAt, space, pinned.id, openOnly, tuning);
  return [score, ...rest];
}

/** The ranking's knobs the matching benchmark sweeps (data-pipeline benchmark-matching.ts). */
export interface RankingTuning {
  /** Candidates whose scores share in the genus or family vote. */
  groupPool: number;
  /** How fast a candidate's vote fades with its score gap to the top one (softmax temperature). */
  groupTemperature: number;
  /** Share of the vote the top candidate's genus (else family) needs to be offered. */
  groupShareMin: number;
}

export const RANKING_DEFAULTS: RankingTuning = { groupPool: 10, groupTemperature: 0.01, groupShareMin: 0.7 };

/** The genus, else the family, of the top candidate when the candidates close behind it mostly
 *  share it (see SpeciesSuggestion.probably). Expects `scored` sorted descending. */
export function probableGroup(
  scored: SpeciesSuggestion[],
  taxa: Map<string, Pick<RankSpecies, "genus" | "family" | "taxon_class">>,
  tuning: RankingTuning = RANKING_DEFAULTS,
): ProbableGroup | null {
  const pool = scored.slice(0, tuning.groupPool);
  if (pool.length < 2) return null;
  const weights = pool.map((s) => Math.exp((s.score - pool[0].score) / tuning.groupTemperature));
  const total = weights.reduce((a, b) => a + b, 0);
  const top = taxa.get(pool[0].id);
  for (const rank of ["genus", "family"] as const) {
    const name = top?.[rank];
    if (!name) continue;
    let share = 0;
    let members = 0;
    pool.forEach((s, i) => {
      if (taxa.get(s.id)?.[rank] !== name) return;
      share += weights[i];
      members++;
    });
    // One member is just the top species again, nothing more general to say.
    if (members >= 2 && share / total >= tuning.groupShareMin)
      return { rank, name, taxonClass: top?.taxon_class ?? null };
  }
  return null;
}
