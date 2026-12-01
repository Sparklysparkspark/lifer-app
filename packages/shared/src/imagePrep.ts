// Image maths behind species matching: model input tensors, the animal detector's decoding, and
// which part of the photo the query vector is cut from. Pure, so the hub and the phone prepare a
// photo identically; each side brings its own decoder and model runtime.

// ---------------------------------------------------------------------------------------------
// CLIP-family image encoders
// ---------------------------------------------------------------------------------------------

export const CLIP_INPUT_SIZE = 224;
// CLIP's published normalization constants, expected by every CLIP-family encoder.
export const CLIP_MEAN = [0.48145466, 0.4578275, 0.40821073];
export const CLIP_STD = [0.26862954, 0.26130258, 0.27577711];

/** HWC uint8 RGB into normalized NCHW float32. */
export function normalizedTensor(data: Uint8Array, mean: number[], std: number[]): Float32Array {
  const pixelCount = data.length / 3;
  const floats = new Float32Array(3 * pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    for (let c = 0; c < 3; c++) {
      const value = data[i * 3 + c] / 255;
      floats[c * pixelCount + i] = (value - mean[c]) / std[c];
    }
  }
  return floats;
}

/** 224x224 HWC uint8 RGB into CLIP-normalized NCHW float32. */
export const clipTensor = (data: Uint8Array) => normalizedTensor(data, CLIP_MEAN, CLIP_STD);

/** HWC uint8 RGB into [0,1] CHW float32 (the detectors' input). */
export function unitTensor(rgb: Uint8Array): Float32Array {
  const pixelCount = rgb.length / 3;
  const floats = new Float32Array(3 * pixelCount);
  for (let i = 0; i < pixelCount; i++) for (let c = 0; c < 3; c++) floats[c * pixelCount + i] = rgb[i * 3 + c] / 255;
  return floats;
}

export function l2Normalize(vec: ArrayLike<number>): Float32Array {
  let sumSquares = 0;
  for (let i = 0; i < vec.length; i++) sumSquares += vec[i] * vec[i];
  const norm = Math.sqrt(sumSquares) || 1;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

export interface CropRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Where a centred cover crop to a `side` square puts the photo: it is scaled by `scale` to cover
 *  the square, and `offX`/`offY` of the scaled photo fall outside it. `rect` is the same crop in
 *  the photo's own pixels, for a decoder that crops before it resizes. */
export function coverCrop(width: number, height: number, side = CLIP_INPUT_SIZE) {
  const scale = Math.max(side / width, side / height);
  const offX = (width * scale - side) / 2;
  const offY = (height * scale - side) / 2;
  const cropSide = Math.min(width, height);
  const rect: CropRect = {
    left: Math.floor((width - cropSide) / 2),
    top: Math.floor((height - cropSide) / 2),
    width: cropSide,
    height: cropSide,
  };
  return { scale, offX, offY, rect };
}

// ---------------------------------------------------------------------------------------------
// Animal detection (YOLOv8n COCO, or the MegaDetector animal detector)
// ---------------------------------------------------------------------------------------------
// A whole-image embedding blends in background and lighting, so the query photo is cropped to the
// animal. Only the query is cropped, never stored reference or gallery photos.

export const DETECT_SIZE = 640;
// Gates only the "any class" fallback. Animal-class boxes use the much lower ANIMAL_FLOOR, since
// missing a borderline score means no crop at all.
const CONF_THRESHOLD = 0.25;
// Screens out anchors with no signal; distant birds can score this low.
const ANIMAL_FLOOR = 0.03;
const CROP_PADDING_FRACTION = 0.125;
// A box under this share of the photo is too small to trust on its own (a speck, or a fragment).
const UNSURE_BOX_SHARE = 0.02;
// The animal detector's one "animal" class (any animal at all), given an index past COCO's 80 so
// both detectors' boxes share one numbering.
const ANY_ANIMAL_CLASS_INDEX = 80;
// bird, cat, dog, horse, sheep, cow, elephant, bear, zebra, giraffe (COCO order), and any animal
const ANIMAL_CLASS_INDICES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 23, ANY_ANIMAL_CLASS_INDEX]);
const PERSON_CLASS_INDEX = 0;
// The animal detector's classes (animal, person, vehicle) in that numbering; a vehicle counts as a car.
const ANIMAL_DETECTOR_CLASSES = [ANY_ANIMAL_CLASS_INDEX, PERSON_CLASS_INDEX, 2];
// A 640 px pass shrinks a large photo so much that a small bird vanishes. Overlapping 3x3 tiles
// give it more pixels; tried only when the whole pass isn't confident.
const TILE_GRID = 3;
const TILE_OVERLAP = 0.25;
// The animal detector already finds small subjects at 640 px, so it tiles only a photo with well over
// that many pixels to give it (each of its passes costs several of the basic detector's).
const ANIMAL_DETECTOR_TILE_MIN_SIDE = 2 * DETECT_SIZE;
// Its clear subjects score 0.8 and up; below this the whole-frame pass is likely a guess, and a
// small animal in a big photo is found more surely on the tiles.
const ANIMAL_DETECTOR_TILE_BELOW = 0.5;

export interface Detection {
  score: number;
  classIndex: number;
  /** xyxy in the upright original photo's pixel space. */
  box: [number, number, number, number];
}

export interface SubjectPresence {
  /** Best "person" score anywhere in the frame (COCO class 0). */
  person: number;
  /** Share of the photo the best person box covers, 0 to 1. */
  personArea: number;
  /** Best score for any animal class this detector knows (see ANIMAL_CLASS_INDICES). */
  animal: number;
  /** Confident animal boxes left after NMS, of any animal class. */
  count: number;
}

/** The basic detector's letterbox (ultralytics' preprocessing): the upright photo resized by
 *  `scale` to newWidth x newHeight, then padded with grey (114) by padX/padY to 640x640. */
export function letterboxGeometry(width: number, height: number) {
  const scale = Math.min(DETECT_SIZE / width, DETECT_SIZE / height);
  const newWidth = Math.round(width * scale);
  const newHeight = Math.round(height * scale);
  const padX = Math.floor((DETECT_SIZE - newWidth) / 2);
  const padY = Math.floor((DETECT_SIZE - newHeight) / 2);
  return { scale, newWidth, newHeight, padX, padY };
}

/** Subject candidates in one pass, best first: animal-class boxes over ANIMAL_FLOOR after NMS that
 * score close enough to the best one to be the subject, else the top box of any class over
 * CONF_THRESHOLD, else none. Coordinates are in the 640 px letterboxed canvas. */
function pickDetections(output: Float32Array, numAnchors: number, numClasses: number): Detection[] {
  const animals: Detection[] = [];
  let bestAny: Detection | null = null;
  for (let i = 0; i < numAnchors; i++) {
    let bestClassScore = -Infinity;
    let bestClassIndex = -1;
    for (let c = 0; c < numClasses; c++) {
      const score = output[(4 + c) * numAnchors + i];
      if (score > bestClassScore) {
        bestClassScore = score;
        bestClassIndex = c;
      }
    }
    const isAnimal = ANIMAL_CLASS_INDICES.has(bestClassIndex);
    if (bestClassScore < (isAnimal ? ANIMAL_FLOOR : CONF_THRESHOLD)) continue;
    const cx = output[0 * numAnchors + i];
    const cy = output[1 * numAnchors + i];
    const w = output[2 * numAnchors + i];
    const h = output[3 * numAnchors + i];
    const detection: Detection = {
      score: bestClassScore,
      classIndex: bestClassIndex,
      box: [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2],
    };
    if (isAnimal) animals.push(detection);
    else if (!bestAny || bestClassScore > bestAny.score) bestAny = detection;
  }
  return subjectCandidates(animals, bestAny);
}

/** The basic detector's output ([1, 4 + classes, anchors]) for one letterboxed pass: subject
 *  candidates in the pixel space of the image `geometry` letterboxed, and the presence reading. */
export function readYolo(
  data: Float32Array,
  dims: readonly number[],
  size: { width: number; height: number },
  geometry: { scale: number; padX: number; padY: number },
): { detections: Detection[]; presence: SubjectPresence } {
  const [, numAttrs, numAnchors] = dims as [number, number, number];
  const { scale, padX, padY } = geometry;
  const detections = pickDetections(data, numAnchors, numAttrs - 4).map((d) => ({
    ...d,
    box: d.box.map((v, i) => (v - (i % 2 === 0 ? padX : padY)) / scale) as Detection["box"],
  }));
  // Boxes are in the 640 px canvas; the photo itself fills (width * scale) x (height * scale).
  const imageArea = Math.max(1, size.width * scale * size.height * scale);
  return { detections, presence: readPresence(data, numAnchors, numAttrs - 4, imageArea) };
}

/** Animal boxes that score close enough to the best one to be the subject, after NMS; else the
 *  best box of any other class, else none. */
function subjectCandidates(animals: Detection[], bestAny: Detection | null): Detection[] {
  if (animals.length === 0) return bestAny ? [bestAny] : [];
  animals.sort((a, b) => b.score - a.score);
  const kept: Detection[] = [];
  for (const d of animals) {
    if (d.score < animals[0].score * RIVAL_MIN_RATIO || kept.length === MAX_RIVALS) break;
    if (kept.every((k) => iou(k.box, d.box) < COUNT_IOU)) kept.push(d);
  }
  return kept;
}

// Other animals scoring at least this share of the best one compete to be the subject.
const RIVAL_MIN_RATIO = 0.4;
const MAX_RIVALS = 5;
// Below this share of the sharpest candidate's detail, a candidate counts as out of focus.
const SHARP_SHARE = 0.5;
const EDGE_MARGIN = 0.005;
// The Compare view zooms to the box only from this confidence up; below it shows the whole frame.
export const SUBJECT_FRAMING_MIN = 0.15;
// Two candidates ranking this close are both plausible subjects (a flock): no single framing.
const RIVAL_TIE = 0.85;

/** Where a candidate's box sits in the photo, as the subject ranking weighs it. */
function placement(box: Detection["box"], size: { width: number; height: number }) {
  const [x1, y1, x2, y2] = [box[0] / size.width, box[1] / size.height, box[2] / size.width, box[3] / size.height];
  const share = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const offCentre = Math.hypot((x1 + x2) / 2 - 0.5, (y1 + y2) / 2 - 0.5) / Math.SQRT1_2;
  const atEdge = x1 <= EDGE_MARGIN || y1 <= EDGE_MARGIN || x2 >= 1 - EDGE_MARGIN || y2 >= 1 - EDGE_MARGIN;
  return { share, offCentre: Math.min(1, offCentre), atEdge };
}

/** Ranks subject candidates: the detector's score, weighed toward the sharp, the larger, the
 * central and those clear of the frame edge (a fragment cut off by it, or a stray at the margin).
 * `detail` is each box's Laplacian variance, compared with the sharpest's. Returns the pick and
 * how much to trust it for framing. */
export function pickSubject(
  candidates: Detection[],
  detail: number[],
  size: { width: number; height: number },
): { subject: Detection; confidence: number } | null {
  if (candidates.length === 0) return null;
  const sharpest = Math.max(...detail, 0);
  const ranked = candidates
    .map((d, i) => {
      const { share, offCentre, atEdge } = placement(d.box, size);
      const sharp = sharpest > 0 ? Math.max(0.1, Math.min(1, detail[i] / sharpest / SHARP_SHARE)) : 1;
      const edge = atEdge ? 0.5 : 1;
      const rank = d.score * sharp * edge * (1 - 0.5 * offCentre) * (0.8 + 0.2 * Math.min(1, share / 0.05));
      return { d, rank, edge };
    })
    .sort((a, b) => b.rank - a.rank);
  const [best, rival] = ranked;
  const animal = ANIMAL_CLASS_INDICES.has(best.d.classIndex);
  const tied = rival && rival.rank >= best.rank * RIVAL_TIE && iou(best.d.box, rival.d.box) === 0;
  return { subject: best.d, confidence: animal && !tied ? best.d.score * best.edge : 0 };
}

/** Variance of the Laplacian of a single-channel image inside a box: high for sharp detail. */
export function laplacianVariance(
  grey: Uint8Array,
  width: number,
  height: number,
  box: [number, number, number, number],
): number {
  const x0 = Math.max(1, Math.floor(box[0]));
  const y0 = Math.max(1, Math.floor(box[1]));
  const x1 = Math.min(width - 1, Math.ceil(box[2]));
  const y1 = Math.min(height - 1, Math.ceil(box[3]));
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const i = y * width + x;
      const l = 4 * grey[i] - grey[i - 1] - grey[i + 1] - grey[i - width] - grey[i + width];
      sum += l;
      sumSq += l * l;
      n++;
    }
  return n > 0 ? sumSq / n - (sum / n) ** 2 : 0;
}

// Sharpness is read on a copy this size: enough to tell a soft background bird from a sharp one.
const DETAIL_SIZE = 1024;

/** The greyscale copy sharpness is read on (fill-resized to this size) and the factor that maps
 *  photo pixels onto it. */
export function detailGeometry(size: { width: number; height: number }) {
  const scale = Math.min(1, DETAIL_SIZE / Math.max(size.width, size.height));
  const width = Math.max(1, Math.round(size.width * scale));
  const height = Math.max(1, Math.round(size.height * scale));
  return { scale, width, height };
}

/** Animal-class first, then score: the same preference pickDetections uses within a pass. */
function isBetterDetection(candidate: Detection, current: Detection): boolean {
  const candidateAnimal = ANIMAL_CLASS_INDICES.has(candidate.classIndex);
  const currentAnimal = ANIMAL_CLASS_INDICES.has(current.classIndex);
  if (candidateAnimal !== currentAnimal) return candidateAnimal;
  return candidate.score > current.score;
}

export function buildTiles(width: number, height: number): CropRect[] {
  const stepX = width / TILE_GRID;
  const stepY = height / TILE_GRID;
  const tileWidth = Math.min(width, Math.ceil(stepX * (1 + TILE_OVERLAP)));
  const tileHeight = Math.min(height, Math.ceil(stepY * (1 + TILE_OVERLAP)));
  const tiles: CropRect[] = [];
  for (let row = 0; row < TILE_GRID; row++) {
    for (let col = 0; col < TILE_GRID; col++) {
      const left = Math.min(Math.round(col * stepX), width - tileWidth);
      const top = Math.min(Math.round(row * stepY), height - tileHeight);
      tiles.push({ left: Math.max(0, left), top: Math.max(0, top), width: tileWidth, height: tileHeight });
    }
  }
  return tiles;
}

export interface DetectionOutcome {
  /** Best subject box in the upright original photo's pixel space, or null. */
  box: [number, number, number, number] | null;
  /** The whole-photo pass's candidates in the same space, `box` first. */
  boxes: Array<[number, number, number, number]>;
  /** The detector wasn't sure the box is the animal: it came from the tile fallback or is tiny. */
  unsure: boolean;
  /** How much to trust the box for framing (see pickSubject). */
  confidence: number;
  width: number;
  height: number;
  presence: SubjectPresence;
}

// The animal detector scores some query "animal" up to about this in any photo (foliage, water), so
// the presence reading starts here, where the basic detector's reads near zero on an empty scene.
const ANIMAL_NOISE = 0.15;

/** A box under UNSURE_BOX_SHARE of the frame, cut by its edge (fractions of the image): the bow of
 *  the boat, a post at the margin. It doesn't count as an animal in the photo. */
const edgeSpeck = (cx: number, cy: number, w: number, h: number) =>
  w * h < UNSURE_BOX_SHARE &&
  (cx - w / 2 <= EDGE_MARGIN ||
    cy - h / 2 <= EDGE_MARGIN ||
    cx + w / 2 >= 1 - EDGE_MARGIN ||
    cy + h / 2 >= 1 - EDGE_MARGIN);

/** The animal detector's output: per query, class logits and a (cx, cy, w, h) box as fractions of
 *  the image. Returns the subject candidates in the image's pixel space and the presence reading. */
export function readAnimalDetector(
  logits: Float32Array,
  boxes: Float32Array,
  size: { width: number; height: number },
): { detections: Detection[]; presence: SubjectPresence } {
  const queries = boxes.length / 4;
  const classes = logits.length / queries;
  const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
  const animals: Detection[] = [];
  let bestAny: Detection | null = null;
  const presence: SubjectPresence = { person: 0, personArea: 0, animal: 0, count: 0 };
  const counted: Array<{ score: number; box: Detection["box"] }> = [];
  for (let q = 0; q < queries; q++) {
    const [cx, cy, w, h] = [boxes[q * 4], boxes[q * 4 + 1], boxes[q * 4 + 2], boxes[q * 4 + 3]];
    const box: Detection["box"] = [
      (cx - w / 2) * size.width,
      (cy - h / 2) * size.height,
      (cx + w / 2) * size.width,
      (cy + h / 2) * size.height,
    ];
    let best = -1;
    let bestScore = 0;
    for (let c = 0; c < classes; c++) {
      const score = sigmoid(logits[q * classes + c]);
      const kind = ANIMAL_DETECTOR_CLASSES[c];
      if (kind === ANY_ANIMAL_CLASS_INDEX && score >= ANIMAL_NOISE && !edgeSpeck(cx, cy, w, h))
        presence.animal = Math.max(presence.animal, score);
      if (kind === PERSON_CLASS_INDEX && score > presence.person) {
        presence.person = score;
        presence.personArea = Math.min(1, w * h);
      }
      if (score > bestScore) [best, bestScore] = [c, score];
    }
    const classIndex = ANIMAL_DETECTOR_CLASSES[best] ?? -1;
    const animal = classIndex === ANY_ANIMAL_CLASS_INDEX;
    if (animal && bestScore >= CONF_THRESHOLD) counted.push({ score: bestScore, box });
    if (bestScore < (animal ? ANIMAL_FLOOR : CONF_THRESHOLD)) continue;
    const detection: Detection = { score: bestScore, classIndex, box };
    if (animal) animals.push(detection);
    else if (!bestAny || bestScore > bestAny.score) bestAny = detection;
  }
  presence.count = countBoxes(counted);
  return { detections: subjectCandidates(animals, bestAny), presence };
}

/** Person and animal scores from the basic detector's whole-frame pass. It knows only ten animal
 * kinds, so the useful signal is a confident person with no animal. */
function readPresence(data: Float32Array, numAnchors: number, numClasses: number, imageArea: number): SubjectPresence {
  let person = 0;
  let personArea = 0;
  let animal = 0;
  for (let i = 0; i < numAnchors; i++) {
    const p = data[(4 + PERSON_CLASS_INDEX) * numAnchors + i];
    if (p > person) {
      person = p;
      personArea = Math.min(1, (data[2 * numAnchors + i] * data[3 * numAnchors + i]) / imageArea);
    }
    for (const c of ANIMAL_CLASS_INDICES) {
      if (c >= numClasses) continue;
      const a = data[(4 + c) * numAnchors + i];
      if (a > animal) animal = a;
    }
  }
  return { person, personArea, animal, count: countAnimals(data, numAnchors, numClasses) };
}

// Overlap at which two animal boxes are taken as one animal (ultralytics' NMS default).
const COUNT_IOU = 0.45;

/** Animals in one pass: animal-class boxes over CONF_THRESHOLD after class-agnostic NMS, since
 * the detector names a deer horse in one box and cow in the next. */
export function countAnimals(data: Float32Array, numAnchors: number, numClasses: number): number {
  const boxes: Array<{ score: number; box: [number, number, number, number] }> = [];
  for (let i = 0; i < numAnchors; i++) {
    let score = 0;
    for (const c of ANIMAL_CLASS_INDICES) if (c < numClasses) score = Math.max(score, data[(4 + c) * numAnchors + i]);
    if (score < CONF_THRESHOLD) continue;
    const cx = data[i];
    const cy = data[numAnchors + i];
    const w = data[2 * numAnchors + i];
    const h = data[3 * numAnchors + i];
    boxes.push({ score, box: [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2] });
  }
  return countBoxes(boxes);
}

/** Animals among confident boxes after class-agnostic NMS. */
function countBoxes(boxes: Array<{ score: number; box: [number, number, number, number] }>): number {
  boxes.sort((a, b) => b.score - a.score);
  const kept: Array<[number, number, number, number]> = [];
  for (const { box } of boxes) if (kept.every((k) => iou(k, box) < COUNT_IOU)) kept.push(box);
  return kept.length;
}

function iou(a: [number, number, number, number], b: [number, number, number, number]): number {
  const w = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const h = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const overlap = w * h;
  const union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - overlap;
  return union > 0 ? overlap / union : 0;
}

// An animal across a tile edge, or behind a branch, comes back in pieces. Pieces of the same
// class within one piece's length of each other are joined into one box; faint guesses stay out.
const TILE_MERGE_MIN_SCORE = 0.1;

/** The chosen (else the best) tile detection, grown to take in the other pieces of the same animal. */
export function mergeTileDetections(found: Detection[], chosen?: Detection): Detection | null {
  let best: Detection | null = chosen ?? null;
  if (!best) for (const d of found) if (!best || isBetterDetection(d, best)) best = d;
  if (!best) return null;
  const box = [...best.box] as Detection["box"];
  const longest = (b: Detection["box"]) => Math.max(b[2] - b[0], b[3] - b[1]);
  const pieces = found.filter(
    (d) => d !== best && d.classIndex === best!.classIndex && d.score >= TILE_MERGE_MIN_SCORE,
  );
  for (let grew = true; grew;) {
    grew = false;
    for (let i = pieces.length - 1; i >= 0; i--) {
      const b = pieces[i].box;
      // Reach is from the best piece, not the growing box, so joins can't chain across the photo.
      const reach = Math.max(longest(best.box), longest(b));
      const gapX = Math.max(0, Math.max(box[0], b[0]) - Math.min(box[2], b[2]));
      const gapY = Math.max(0, Math.max(box[1], b[1]) - Math.min(box[3], b[3]));
      if (gapX > reach || gapY > reach) continue;
      box[0] = Math.min(box[0], b[0]);
      box[1] = Math.min(box[1], b[1]);
      box[2] = Math.max(box[2], b[2]);
      box[3] = Math.max(box[3], b[3]);
      pieces.splice(i, 1);
      grew = true;
    }
  }
  return { ...best, box };
}

export interface DetectionPass {
  /** Subject candidates in the photo's pixel space. */
  detections: Detection[];
  presence: SubjectPresence;
}

/** Finds the photo's subject: a whole-photo pass, then overlapping tiles when that pass is weak.
 *  The caller runs the detector: `wholePass` on the upright photo, `tilePasses` on each tile (its
 *  boxes already shifted into the photo's space), `detail` for each box's laplacianVariance. */
export async function detectSubject(
  size: { width: number; height: number },
  animalDetector: boolean,
  io: {
    wholePass(): Promise<DetectionPass>;
    tilePasses(tiles: CropRect[]): Promise<DetectionPass[]>;
    detail(boxes: Detection["box"][]): Promise<number[]>;
  },
): Promise<DetectionOutcome> {
  const whole = await io.wholePass();
  const presence = whole.presence;
  // Sharpness is only read when there is a choice to make.
  const choose = async (candidates: Detection[]) =>
    pickSubject(candidates, candidates.length > 1 ? await io.detail(candidates.map((d) => d.box)) : [], size);
  let picked = await choose(whole.detections);
  let fromTiles = false;
  // Also tile after a weak whole-pass guess, since a small subject almost always scores faintly.
  // Whichever result looks better wins.
  const tileable = !animalDetector || Math.max(size.width, size.height) >= ANIMAL_DETECTOR_TILE_MIN_SIDE;
  const tileBelow = animalDetector ? ANIMAL_DETECTOR_TILE_BELOW : CONF_THRESHOLD;
  if (tileable && (!whole.detections[0] || whole.detections[0].score < tileBelow)) {
    const found: Detection[] = [];
    for (const { detections } of await io.tilePasses(buildTiles(size.width, size.height)))
      if (detections[0]) found.push(detections[0]);
    const tiledPick = await choose(found);
    const tiled = tiledPick && mergeTileDetections(found, tiledPick.subject);
    if (tiled && (!picked || isBetterDetection(tiled, picked.subject))) {
      picked = { subject: tiled, confidence: tiledPick.confidence };
      fromTiles = true;
    }
  }
  const box = picked?.subject.box ?? null;
  const boxShare = box ? ((box[2] - box[0]) * (box[3] - box[1])) / Math.max(1, size.width * size.height) : 0;
  const unsure = !box || fromTiles || boxShare < UNSURE_BOX_SHARE;
  const rivals = whole.detections.map((d) => d.box).filter((b) => b !== box);
  return {
    box,
    boxes: box ? [box, ...rivals] : rivals,
    unsure,
    confidence: picked?.confidence ?? 0,
    width: size.width,
    height: size.height,
    presence,
  };
}

/** The padded subject crop in the original photo's pixel space, or null when not worth cropping.
 * Made square by taking in more of the photo, so the square model input doesn't cut the subject. */
export function subjectCropRect(outcome: Pick<DetectionOutcome, "box" | "width" | "height">): CropRect | null {
  const orig = { width: outcome.width, height: outcome.height };
  if (!outcome.box || orig.width < 1 || orig.height < 1) return null;
  const [x1, y1, x2, y2] = outcome.box;
  const padX = (x2 - x1) * CROP_PADDING_FRACTION;
  const padY = (y2 - y1) * CROP_PADDING_FRACTION;
  const side = Math.min(Math.max(x2 - x1 + 2 * padX, y2 - y1 + 2 * padY), orig.width, orig.height);
  if (side < 10) return null; // degenerate box, not worth cropping to
  const size = Math.floor(side);
  const left = Math.round(Math.min(Math.max((x1 + x2) / 2 - size / 2, 0), orig.width - size));
  const top = Math.round(Math.min(Math.max((y1 + y2) / 2 - size / 2, 0), orig.height - size));
  return { left, top, width: size, height: size };
}
