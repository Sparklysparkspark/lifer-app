// Development only: runs the on-device parity fixture (packages/core/src/species/__fixtures__/
// on-device-parity) through the phone's own pipeline (native pixels, onnxruntime, shared maths) and
// compares with the desktop: cosine of each crop and whole vector, and the top 5 against the
// manifest's float16 expectations. The simulator reads the fixture and models from the Mac's disk.
// Also times a ranking over a checklist-sized store. Writes /tmp/lifer-parity.json.
import { File } from "expo-file-system";
import {
  CLIP_SPACE,
  ID_SPACE,
  cosineSimilarity,
  decodeFloat16,
  encodeFloat16,
  rankCandidates,
  type CandidateEntry,
  type SpeciesSuggestion,
} from "@lifer/shared";
import { photoVectors, type Pixels } from "../identify/pipeline";
import { loadModels, loadScorer, nativePixels } from "../identify/runtime";
import { BLOCK_ROWS, dotsInJs, projected, type RefMatrix } from "../identify/refStore";

const DIM = 768;

interface Manifest {
  takenAt: string;
  limit: number;
  photos: { file: string; variant: string }[];
  species: Array<{
    species_id: string;
    common_name: string | null;
    scientific_name: string;
    genus: string | null;
    family: string | null;
    taxon_class: string | null;
    taxon_order: string | null;
    ref_license: string | null;
    is_vagrant: boolean | null;
    local_tier: string | null;
    seasonality: number[] | null;
    vectors: Record<
      string,
      { ref: number | null; gallery: number[]; gallery_licenses: (string | null)[]; text: number | null }
    >;
  }>;
  spaces: Record<string, { queries: Array<{ photo: string; crop: number; whole: number; top: SpeciesSuggestion[] }> }>;
}

export interface ParityRow {
  photo: string;
  variant: string;
  crop: number;
  whole: number;
  sameTop5: boolean;
  sameTop1: boolean;
  phoneTop: string[];
  desktopTop: string[];
  ms: number;
}

export interface ParityReport {
  space: string;
  rows: ParityRow[];
  minCosine: number;
  belowTarget: number;
  top5Matches: number;
  loadMs: number;
  medianMs: number;
  rankBench?: RankBench;
  error?: string;
}

const fileUri = (p: string) => (p.startsWith("file://") ? p : `file://${p}`);

async function rows(dir: string, key: string): Promise<Float32Array[]> {
  const bytes = await new File(fileUri(`${dir}/${key}.f16`)).bytes();
  const all = decodeFloat16(new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2));
  return Array.from({ length: all.length / DIM }, (_, i) => all.subarray(i * DIM, (i + 1) * DIM));
}

export interface RankBench {
  species: number;
  vectors: number;
  /** Dot products in onnxruntime, then the ranking: what the phone does. */
  ms: number;
  dotsMs: number;
  /** The same dot products in Hermes, as before. */
  hermesDotsMs: number;
  /** Whether both gave the same float32 dot products, bit for bit. */
  identical: boolean;
}

/** A ranking over `species` made-up candidates of 5 float16 vectors each, as the phone's store holds them. */
async function rankBench(species: number): Promise<RankBench> {
  const unit = () => {
    const v = Float32Array.from({ length: DIM }, () => Math.random() - 0.5);
    const n = Math.hypot(...v);
    return v.map((x) => x / n);
  };
  const rows = species * 5;
  const blocks = Array.from({ length: Math.ceil(rows / BLOCK_ROWS) }, (_, b) =>
    encodeFloat16(
      Float32Array.from({ length: Math.min(BLOCK_ROWS, rows - b * BLOCK_ROWS) * DIM }, () => Math.random() - 0.5),
    ),
  );
  const m: RefMatrix = {
    rows,
    blocks,
    species: Array.from({ length: species }, (_, k) => ({
      species: {
        species_id: `s${k}`,
        common_name: null,
        scientific_name: `Genus${k % 900} species${k}`,
        genus: `Genus${k % 900}`,
        family: null,
        taxon_class: "aves",
        taxon_order: null,
        ref_license: null,
        gallery_licenses: [null, null, null],
      },
      row: k * 5,
      hasRef: true,
      gallery: 3,
      hasText: true,
    })),
  };
  const q = [unit(), unit()];
  let t = Date.now();
  const before = dotsInJs(m, q);
  const hermesDotsMs = Date.now() - t;
  const scorer = await loadScorer();
  try {
    await scorer.dots(m, q); // the first run sets up onnxruntime's buffers
    t = Date.now();
    const dots = await scorer.dots(m, q);
    const dotsMs = Date.now() - t;
    const p = projected(m, q, dots);
    const entries: CandidateEntry[] = p.species.map((s) => ({
      species: s,
      is_vagrant: null,
      local_tier: null,
      seasonality: null,
    }));
    rankCandidates(entries, new Map(), p.frames, 5, null, ID_SPACE, null, false);
    const identical = dots.every((d, i) => Object.is(d, before[i]));
    return { species, vectors: rows, ms: Date.now() - t, dotsMs, hermesDotsMs, identical };
  } finally {
    await scorer.release();
  }
}

export async function runParity(o: {
  fixtureDir: string;
  encoder: string;
  detector: string;
  space?: "id" | "clip";
  benchSpecies?: number;
  /** A folder to write each photo's 224 px inputs, rects and vectors to, for checking on the Mac. */
  dump?: string;
}): Promise<ParityReport> {
  const key = o.space ?? "id";
  const report: ParityReport = {
    space: key,
    rows: [],
    minCosine: 1,
    belowTarget: 0,
    top5Matches: 0,
    loadMs: 0,
    medianMs: 0,
  };
  try {
    const manifest = JSON.parse(await new File(fileUri(`${o.fixtureDir}/manifest.json`)).text()) as Manifest;
    const stored = await rows(o.fixtureDir, key);
    const entries: CandidateEntry[] = manifest.species.map((sp) => {
      const v = sp.vectors[key];
      return {
        species: {
          ...sp,
          ref_embedding: v.ref == null ? null : stored[v.ref],
          gallery_embeddings: v.gallery.map((r) => stored[r]),
          gallery_licenses: v.gallery_licenses,
          text_embedding: v.text == null ? null : stored[v.text],
        },
        is_vagrant: sp.is_vagrant,
        local_tier: sp.local_tier,
        seasonality: sp.seasonality,
      };
    });
    let t = Date.now();
    const models = await loadModels(o.encoder, o.detector);
    report.loadMs = Date.now() - t;
    const variants = new Map(manifest.photos.map((p) => [p.file, p.variant]));
    try {
      for (const q of manifest.spaces[key].queries) {
        t = Date.now();
        const reads: { rect: unknown; width: number; height: number; bytes: Uint8Array }[] = [];
        const px: Pixels = o.dump
          ? {
              size: nativePixels.size,
              read: async (uri, rect, width, height) => {
                const bytes = await nativePixels.read(uri, rect, width, height);
                if (width === 224) reads.push({ rect, width, height, bytes });
                return bytes;
              },
            }
          : nativePixels;
        const { vectors, outcome } = await photoVectors(px, models, `${o.fixtureDir}/photos/${q.photo}`);
        if (o.dump) {
          reads.forEach((r, k) => new File(fileUri(`${o.dump}/${q.photo}.${k}.rgb`)).write(r.bytes));
          new File(fileUri(`${o.dump}/${q.photo}.json`)).write(
            JSON.stringify({
              rects: reads.map((r) => r.rect),
              box: outcome?.box ?? null,
              unsure: outcome?.unsure ?? null,
              crop: Array.from(vectors[0]),
              whole: Array.from(vectors[1]),
            }),
          );
        }
        const ms = Date.now() - t;
        const ranked = rankCandidates(
          entries,
          new Map(),
          vectors,
          manifest.limit,
          new Date(manifest.takenAt),
          key === "clip" ? CLIP_SPACE : ID_SPACE,
          null,
          false,
        );
        const phoneTop = ranked.map((s) => s.scientific_name);
        const desktopTop = q.top.map((s) => s.scientific_name);
        report.rows.push({
          photo: q.photo,
          variant: variants.get(q.photo) ?? "",
          crop: cosineSimilarity(vectors[0], stored[q.crop]),
          whole: cosineSimilarity(vectors[1], stored[q.whole]),
          sameTop5: phoneTop.join() === desktopTop.join(),
          sameTop1: phoneTop[0] === desktopTop[0],
          phoneTop,
          desktopTop,
          ms,
        });
        nativePixels.release();
      }
    } finally {
      await models.release();
    }
    const cos = report.rows.flatMap((r) => [r.crop, r.whole]);
    report.minCosine = Math.min(...cos);
    report.belowTarget = report.rows.filter((r) => r.crop < 0.99 || r.whole < 0.99).length;
    report.top5Matches = report.rows.filter((r) => r.sameTop5).length;
    const times = report.rows.map((r) => r.ms).sort((a, b) => a - b);
    report.medianMs = times[Math.floor(times.length / 2)] ?? 0;
    if (o.benchSpecies) report.rankBench = await rankBench(o.benchSpecies);
  } catch (e) {
    report.error = String((e as Error)?.stack ?? e);
  }
  console.log("parity", o.dump ?? "no dump", report.rows.length, report.minCosine);
  new File("file:///tmp/lifer-parity.json").write(JSON.stringify(report, null, 1));
  return report;
}
