// Reading a vehicle from the picture with CLIP zero-shot prompts: is it a car, aircraft, boat or
// train, and which catalog entry is it most like. Uses the whole-photo vector import already
// computes, so only the text vectors are new (embedded once and kept).
import { embedTextVectors, isTextModelDownloaded } from "@lifer/core/species/textEmbedding.js";
import type { VehicleKind } from "@lifer/shared";
import { fullName, type Subject } from "./catalog.js";

const KIND_PROMPTS: Record<VehicleKind, string[]> = {
  car: [
    "a photo of a car",
    "a race car on a track",
    "a sports car",
    "a vintage car",
    "a rally car",
    "a pickup truck",
    "a car at a car show",
    "a motorcycle",
    "a truck",
    "a bus",
  ],
  aircraft: [
    "a photo of an airplane",
    "an airliner",
    "a military jet",
    "a helicopter",
    "a small propeller plane",
    "an airplane landing at an airport",
  ],
  boat: ["a photo of a ship", "a photo of a boat", "a sailboat", "a container ship", "a ferry", "a yacht"],
  train: ["a train", "a locomotive", "a steam locomotive", "a tram", "a high-speed train", "a subway train"],
};
// What a vehicle check has to beat: wildlife (a bird in flight is the classic aircraft mix-up)
// and the everyday scenes Lifer's wildlife check knows.
const OTHER_PROMPTS = [
  "a photo of a bird",
  "a bird in flight",
  "a flock of birds in the sky",
  "a photo of a wild animal",
  "a photo of a mammal",
  "a photo of a fish",
  "a photo of an insect",
  "a photo of a person",
  "a landscape",
  "a building",
  "a photo of a plant",
  "a screenshot",
];
// The vehicle share a photo needs before Lifer files it as a vehicle.
export const VEHICLE_MIN = 0.6;
// CLIP's own logit scale, which turns cosine similarities into a sharp reading.
const LOGIT_SCALE = 100;
// A suggested model or variant needs this share of the reading; below it, its make or maker
// needs MAKE_MIN of the reading summed over its models.
const SUBJECT_MIN = 0.3;
const MAKE_MIN = 0.5;

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

function softmax(sims: number[]): number[] {
  const max = Math.max(...sims);
  const w = sims.map((s) => Math.exp(LOGIT_SCALE * (s - max)));
  const total = w.reduce((a, b) => a + b, 0);
  return w.map((x) => x / total);
}

interface KindVectors {
  kinds: Array<{ kind: VehicleKind; vectors: Float32Array[] }>;
  other: Float32Array[];
}

/** The kind with the largest share among `allowed`, when those kinds together hold at least
 *  VEHICLE_MIN of it. A kind left out still competes, so a train with trains off isn't a car. */
export function judgeKind(
  image: ArrayLike<number>,
  { kinds, other }: KindVectors,
  allowed: readonly VehicleKind[],
): { kind: VehicleKind; share: number } | null {
  const sims = [...kinds.flatMap((k) => k.vectors.map((v) => dot(image, v))), ...other.map((v) => dot(image, v))];
  const p = softmax(sims);
  let at = 0;
  const shares = kinds.map((k) => {
    const share = p.slice(at, at + k.vectors.length).reduce((a, b) => a + b, 0);
    at += k.vectors.length;
    return { kind: k.kind, share };
  });
  const mine = shares.filter((s) => allowed.includes(s.kind));
  const vehicle = mine.reduce((a, b) => a + b.share, 0);
  if (mine.length === 0 || vehicle < VEHICLE_MIN) return null;
  const best = mine.reduce((a, b) => (b.share > a.share ? b : a));
  return { kind: best.kind, share: vehicle };
}

/** The most likely entry among `leaves` (the catalog's most specific entries of one kind): the
 *  leaf when it clearly leads, else its make when the make's models together do, else nothing. */
export function judgeSubject(
  image: ArrayLike<number>,
  leaves: ReadonlyArray<{ subject: Subject; vector: Float32Array }>,
): { subjectId: string; confidence: number } | null {
  if (leaves.length === 0) return null;
  const p = softmax(leaves.map((l) => dot(image, l.vector)));
  const top = p.indexOf(Math.max(...p));
  if (p[top] >= SUBJECT_MIN) return { subjectId: leaves[top].subject.id, confidence: p[top] };
  const byParent = new Map<string, number>();
  leaves.forEach((l, i) => {
    if (l.subject.parentId) byParent.set(l.subject.parentId, (byParent.get(l.subject.parentId) ?? 0) + p[i]);
  });
  const [parentId, share] = [...byParent].reduce((a, b) => (b[1] > a[1] ? b : a), ["", 0]);
  return share >= MAKE_MIN ? { subjectId: parentId, confidence: share } : null;
}

// Embedded once, in one worker job; a failure is retried on the next photo.
let kindVectors: Promise<KindVectors> | null = null;
export function kindPrompts(): Promise<KindVectors> {
  const kinds = Object.keys(KIND_PROMPTS) as VehicleKind[];
  kindVectors ??= embedTextVectors([...kinds.flatMap((k) => KIND_PROMPTS[k]), ...OTHER_PROMPTS]).then(
    (vectors) => {
      let at = 0;
      const out = kinds.map((kind) => ({ kind, vectors: vectors.slice(at, (at += KIND_PROMPTS[kind].length)) }));
      return { kinds: out, other: vectors.slice(at) };
    },
    (err) => {
      kindVectors = null;
      throw err;
    },
  );
  return kindVectors;
}

const SUBJECT_TEMPLATE: Record<VehicleKind, (name: string) => string> = {
  car: (name) => `a photo of a ${name}, a type of car.`,
  aircraft: (name) => `a photo of a ${name}, a type of aircraft.`,
  boat: (name) => `a photo of a ${name}, a type of boat.`,
  train: (name) => `a photo of a ${name}, a type of train.`,
};
// By prompt text, so a new user entry costs one more vector, not a whole new batch.
const subjectVectors = new Map<string, Float32Array>();

/** Which kind of vehicle the photo shows, if it clearly is one of `kinds`. Null without the text
 *  model, or when it can't be told. Never throws. */
export async function readVehicleKind(
  image: ArrayLike<number>,
  kinds: readonly VehicleKind[],
): Promise<{ kind: VehicleKind; share: number } | null> {
  if (!isTextModelDownloaded() || kinds.length === 0) return null;
  try {
    return judgeKind(image, await kindPrompts(), kinds);
  } catch {
    return null;
  }
}

/** The catalog entry the photo looks most like, among `kind`'s most specific entries. Null when
 *  `kind` isn't one of the user's `kinds`. Never throws. */
export async function suggestFromPicture(
  image: ArrayLike<number>,
  kind: VehicleKind,
  subjects: readonly Subject[],
  kinds: readonly VehicleKind[],
): Promise<{ subjectId: string; confidence: number } | null> {
  if (!isTextModelDownloaded() || !kinds.includes(kind)) return null;
  try {
    const byId = new Map(subjects.map((s) => [s.id, s]));
    const parents = new Set(subjects.map((s) => s.parentId));
    const leaves = subjects.filter((s) => s.kind === kind && !parents.has(s.id));
    const prompts = leaves.map((s) => SUBJECT_TEMPLATE[kind](fullName(s, byId)));
    const missing = [...new Set(prompts.filter((p) => !subjectVectors.has(p)))];
    const vectors = await embedTextVectors(missing, "background");
    missing.forEach((p, i) => subjectVectors.set(p, vectors[i]));
    return judgeSubject(
      image,
      leaves.map((subject, i) => ({ subject, vector: subjectVectors.get(prompts[i])! })),
    );
  } catch {
    return null;
  }
}
