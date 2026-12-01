// Writes the on-device matching parity fixture (docs/plans/on-device-matching.md, stage 1): about
// 30 photos, the desktop's subject-crop and whole-photo vectors for each (CLIP and the
// identification model, int8 on the CPU as the phone runs them), a compact candidate set from the
// catalog, and each photo's top 5 from the production ranking. The phone's pipeline is held to it.
//
//   LIFER_CACHE_DIR=~/Library/Caches/app.lifer.desktop npm run on-device-parity -w data-pipeline
//
// LIFER_CACHE_DIR points at the folder holding models/. A model that isn't there is skipped.
// The first run picks reference photos from --photos and writes them (downscaled, plus rotated,
// greyscale, HEIC and small-subject variants) into the fixture; later runs reuse those photos.
// Reads the database (DATABASE_URL) only.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { clipModel } from "@lifer/core/species/clipModel.js";
import { idModel } from "@lifer/core/species/idModel.js";
import { BASIC_DETECTOR_MODEL_PATH } from "@lifer/core/species/inference.js";
import { handleRequest, type AnalyzeResult } from "@lifer/core/species/inferenceWorker.js";
import { CLIP_SPACE, ID_SPACE, rankCandidates, type CandidateEntry, type VectorSpace } from "@lifer/shared";
import { decodeFloat16, encodeFloat16 } from "@lifer/shared/src/float16.js";
import { pool } from "../db.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const { values: args } = parseArgs({
  options: {
    photos: {
      type: "string",
      default: path.join(os.homedir(), "Library/Application Support/app.lifer.desktop/app-data/reference-display"),
    },
    out: {
      type: "string",
      default: path.join(REPO_ROOT, "packages/core/src/species/__fixtures__/on-device-parity"),
    },
  },
});
const OUT = args.out!;
const PHOTO_DIR = path.join(OUT, "photos");
const DIM = 768;
// The photo every query is "taken" on, so off-season candidates are demoted somewhere.
const TAKEN_AT = "2026-06-15T12:00:00Z";
const LIMIT = 5;
const PHOTO_LONG_EDGE = 512;
// Species per class, chosen for variety; each brings a few look-alikes (genus, then family).
const PER_CLASS: Record<string, number> = {
  aves: 6,
  mammalia: 4,
  squamata: 3,
  actinopterygii: 3,
  amphibia: 2,
  testudines: 1,
  crustacea: 1,
  nudibranchs: 1,
  cephalopoda: 1,
  marine_mollusks: 1,
  echinodermata: 1,
};
const GENUS_MATES = 4;
const FAMILY_MATES = 2;
const GALLERY_CAP = 3;
// A gallery vector this close to a fixture species' reference vector is the fixture photo itself.
const SAME_PHOTO = 0.95;

interface FixturePhoto {
  file: string;
  species_id: string;
  scientific_name: string;
  variant: "original" | "exif-rotated" | "greyscale" | "heic" | "small-subject";
  credit: string | null;
  license: string | null;
}

const SPACES: Array<{ key: "clip" | "id"; space: VectorSpace; modelPath: string }> = [
  { key: "clip", space: CLIP_SPACE, modelPath: clipModel.path },
  { key: "id", space: ID_SPACE, modelPath: idModel.path },
];

async function pickPhotos(): Promise<FixturePhoto[]> {
  const picked: FixturePhoto[] = [];
  for (const [cls, n] of Object.entries(PER_CLASS)) {
    // Open licences first; md5 order is a fixed shuffle. A genus with mates makes rankings close.
    const res = await pool.query<{ id: string; scientific_name: string; credit: string; license: string }>(
      `SELECT s.id, s.scientific_name, s.reference_credit AS credit, s.reference_license AS license
         FROM species s
        WHERE s.taxon_class = $1 AND s.reference_display_path IS NOT NULL AND s.genus IS NOT NULL
          AND EXISTS (SELECT 1 FROM id_model_gallery_embeddings g WHERE g.species_id = s.id)
          AND (SELECT count(*) FROM species m WHERE m.genus = s.genus AND m.id <> s.id
                 AND EXISTS (SELECT 1 FROM id_model_reference_embeddings r WHERE r.species_id = m.id)) >= 2
        ORDER BY (s.reference_license IN ('cc0', 'cc-by', 'cc-by-sa')) DESC, md5(s.id::text)
        LIMIT 200`,
      [cls],
    );
    const usable = res.rows.filter((r) => existsSync(path.join(args.photos!, `${r.id}.webp`))).slice(0, n);
    if (usable.length < n) console.warn(`only ${usable.length} of ${n} ${cls} photos found in ${args.photos}`);
    for (const r of usable)
      picked.push({
        file: `${r.scientific_name.replaceAll(" ", "_")}.jpg`,
        species_id: r.id,
        scientific_name: r.scientific_name,
        variant: "original",
        credit: r.credit,
        license: r.license,
      });
  }
  return picked;
}

async function writePhotos(originals: FixturePhoto[]): Promise<FixturePhoto[]> {
  mkdirSync(PHOTO_DIR, { recursive: true });
  const out: FixturePhoto[] = [];
  for (const p of originals) {
    await sharp(path.join(args.photos!, `${p.species_id}.webp`))
      .rotate()
      .resize(PHOTO_LONG_EDGE, PHOTO_LONG_EDGE, { fit: "inside" })
      .jpeg({ quality: 85 })
      .toFile(path.join(PHOTO_DIR, p.file));
    out.push(p);
  }
  const variant = (p: FixturePhoto, kind: FixturePhoto["variant"], ext = "jpg"): FixturePhoto => ({
    ...p,
    variant: kind,
    file: p.file.replace(/\.jpg$/, ext === "jpg" ? `.${kind}.jpg` : `.${ext}`),
  });
  const src = (p: FixturePhoto) => path.join(PHOTO_DIR, p.file);
  // Stored a quarter turn off with EXIF orientation 6, so it only looks right once rotated.
  const rotated = variant(originals[0], "exif-rotated");
  await sharp(src(originals[0]))
    .rotate(270)
    .withMetadata({ orientation: 6 })
    .jpeg({ quality: 85 })
    .toFile(src(rotated));
  const grey = variant(originals[6], "greyscale");
  await sharp(src(originals[6])).greyscale().toColourspace("b-w").jpeg({ quality: 85 }).toFile(src(grey));
  out.push(rotated, grey);
  for (const p of [originals[1], originals[10]]) {
    const heic = variant(p, "heic", "heic");
    try {
      execFileSync("sips", ["-s", "format", "heic", src(p), "--out", src(heic)], { stdio: "ignore" });
      out.push(heic);
    } catch {
      console.warn("no HEIC converter (sips): skipping the HEIC variants");
    }
  }
  // Shrunk into the middle of a blurred copy 3x its size, so the animal is small in the frame.
  for (const p of [originals[2], originals[13]]) {
    const small = variant(p, "small-subject");
    const { width = 1, height = 1 } = await sharp(src(p)).metadata();
    const [w, h] = [width * 3, height * 3];
    const photo = await sharp(src(p)).toBuffer();
    await sharp(photo)
      .resize(w, h, { fit: "fill" })
      .blur(40)
      .composite([{ input: photo, left: width, top: height }])
      .jpeg({ quality: 80 })
      .toFile(src(small));
    out.push(small);
  }
  return out;
}

async function embed(photos: FixturePhoto[], modelPath: string) {
  const hooks = { runStarted() {}, runEnded() {} };
  const target = (crop: boolean) => ({ modelPath, missingMessage: "model missing", crop });
  const out: Array<{ crop: Float32Array; whole: Float32Array; unsure: boolean }> = [];
  for (const p of photos) {
    const r = (await handleRequest(
      {
        op: "analyze",
        image: { path: path.join(PHOTO_DIR, p.file) },
        key: null,
        targets: [target(true), target(false)],
        detectorPath: BASIC_DETECTOR_MODEL_PATH,
        presence: false,
        cardCrop: false,
        subject: true,
      },
      hooks,
    )) as AnalyzeResult;
    const [crop, whole] = r.vectors;
    if (!(crop instanceof Float32Array) || !(whole instanceof Float32Array))
      throw new Error(`${p.file}: ${"error" in crop ? crop.error : "error" in whole ? whole.error : ""}`);
    out.push({ crop, whole, unsure: r.subjectUnsure ?? true });
  }
  return out;
}

/** Fixture species plus look-alikes: genus mates, then family mates, all with vectors in both spaces. */
async function candidateIds(fixtureIds: string[]): Promise<string[]> {
  const res = await pool.query<{ id: string }>(
    `WITH f AS (SELECT id, genus, family FROM species WHERE id = ANY($1::uuid[])),
          ok AS (SELECT s.* FROM species s
                  WHERE EXISTS (SELECT 1 FROM id_model_reference_embeddings r WHERE r.species_id = s.id)
                    AND EXISTS (SELECT 1 FROM species_reference_embeddings r WHERE r.species_id = s.id)),
          g AS (SELECT o.id, row_number() OVER (PARTITION BY f.id ORDER BY md5(o.id::text)) AS n
                  FROM f JOIN ok o ON o.genus = f.genus AND o.id <> f.id),
          fam AS (SELECT o.id, row_number() OVER (PARTITION BY f.id ORDER BY md5(o.id::text)) AS n
                    FROM f JOIN ok o ON o.family = f.family AND o.genus <> f.genus)
     SELECT id FROM f
     UNION SELECT id FROM g WHERE n <= $2
     UNION SELECT id FROM fam WHERE n <= $3`,
    [fixtureIds, GENUS_MATES, FAMILY_MATES],
  );
  return res.rows.map((r) => r.id).sort();
}

interface StoredSpecies {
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
  /** Row indexes into <space>.f16, per space. */
  vectors: Record<
    string,
    { ref: number | null; gallery: number[]; gallery_licenses: (string | null)[]; text: number | null }
  >;
}

class VectorFile {
  rows: Float32Array[] = [];
  /** The same vectors at full precision, to see what float16 storage changes. */
  full: Float32Array[] = [];
  add(v: ArrayLike<number>): number {
    // Stored as float16, so the expected rankings are computed from exactly what's stored.
    this.rows.push(decodeFloat16(encodeFloat16(v)));
    this.full.push(Float32Array.from(v));
    return this.rows.length - 1;
  }
  write(file: string) {
    const all = new Float32Array(this.rows.length * DIM);
    this.rows.forEach((r, i) => all.set(r, i * DIM));
    writeFileSync(file, encodeFloat16(all));
  }
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

async function main() {
  const manifestPath = path.join(OUT, "manifest.json");
  let photos: FixturePhoto[];
  if (existsSync(manifestPath))
    photos = (JSON.parse(readFileSync(manifestPath, "utf8")) as { photos: FixturePhoto[] }).photos;
  else {
    const originals = await pickPhotos();
    if (originals.length < 14) throw new Error(`only ${originals.length} usable reference photos in ${args.photos}`);
    photos = await writePhotos(originals);
  }
  const fixtureIds = [...new Set(photos.map((p) => p.species_id))];
  const ids = await candidateIds(fixtureIds);
  const meta = await pool.query<Omit<StoredSpecies, "vectors" | "is_vagrant" | "local_tier" | "seasonality">>(
    `SELECT id AS species_id, common_name, scientific_name, genus, family, taxon_class, taxon_order,
            reference_license AS ref_license
       FROM species WHERE id = ANY($1::uuid[]) ORDER BY id`,
    [ids],
  );
  // A spread of occurrence context, so the vagrant, tier and season factors are exercised.
  const species: StoredSpecies[] = meta.rows.map((r, i) => ({
    ...r,
    is_vagrant: i % 7 === 3 ? true : null,
    local_tier: i % 5 === 2 ? "rare" : i % 11 === 4 ? "legendary" : null,
    seasonality: i % 6 === 1 ? [10, 9, 6, 3, 1, 0, 0, 0, 1, 3, 6, 9] : null,
    vectors: {},
  }));

  const result: Record<string, unknown> = {};
  for (const { key, space, modelPath } of SPACES) {
    if (!existsSync(modelPath)) {
      console.warn(`${space.modelVersion}: no model at ${modelPath}, skipping this space`);
      continue;
    }
    const file = new VectorFile();
    const rowsOf = async (table: string, version: string, extra = "") =>
      (
        await pool.query<{ species_id: string; embedding: number[]; license?: string | null }>(
          `SELECT species_id, embedding${extra} FROM ${table}
            WHERE species_id = ANY($1::uuid[]) AND model_version = $2 ORDER BY species_id, embedding::text`,
          [ids, version],
        )
      ).rows;
    const galleryLicense = space.galleryTable === "species_reference_gallery_embeddings" ? ", license" : "";
    const [refs, gallery, texts] = await Promise.all([
      rowsOf(space.referenceTable, space.modelVersion),
      rowsOf(space.galleryTable, space.modelVersion, galleryLicense),
      rowsOf(space.textTable, space.textModelVersion),
    ]);
    for (const sp of species) {
      const ref = refs.find((r) => r.species_id === sp.species_id)?.embedding ?? null;
      const own = fixtureIds.includes(sp.species_id);
      // A fixture photo is its species' reference photo: its own vectors leave the candidate set,
      // so the species has to be found from its other photos.
      const gal = gallery
        .filter((g) => g.species_id === sp.species_id && !(own && ref && dot(g.embedding, ref) > SAME_PHOTO))
        .slice(0, GALLERY_CAP);
      const text = texts.find((t) => t.species_id === sp.species_id)?.embedding ?? null;
      sp.vectors[key] = {
        ref: ref && !own ? file.add(ref) : null,
        gallery: gal.map((g) => file.add(g.embedding)),
        gallery_licenses: gal.map((g) => g.license ?? null),
        text: text ? file.add(text) : null,
      };
    }
    const entriesFrom = (rows: Float32Array[]): CandidateEntry[] =>
      species.map((sp) => {
        const v = sp.vectors[key];
        return {
          species: {
            ...sp,
            ref_embedding: v.ref == null ? null : rows[v.ref],
            gallery_embeddings: v.gallery.map((i) => rows[i]),
            gallery_licenses: v.gallery_licenses,
            text_embedding: v.text == null ? null : rows[v.text],
          },
          is_vagrant: sp.is_vagrant,
          local_tier: sp.local_tier,
          seasonality: sp.seasonality,
        };
      });
    const entries = entriesFrom(file.rows);
    const fullEntries = entriesFrom(file.full);

    console.log(`${space.modelVersion}: embedding ${photos.length} photos`);
    const vectors = await embed(photos, modelPath);
    let float32Differs = 0;
    const queries = vectors.map((q, i) => {
      const crop = file.add(q.crop);
      const whole = file.add(q.whole);
      const rank = (es: CandidateEntry[], vs: ArrayLike<number>[]) =>
        rankCandidates(es, new Map(), vs, LIMIT, new Date(TAKEN_AT), space, null, false);
      const top = rank(entries, [file.rows[crop], file.rows[whole]]);
      const full = rank(fullEntries, [q.crop, q.whole]);
      if (full.map((s) => s.id).join() !== top.map((s) => s.id).join()) {
        float32Differs++;
        console.log(`  float16 changed the top 5 of ${photos[i].file}:`);
        for (const r of [full, top])
          console.log(`    ${r.map((s) => `${s.scientific_name} ${s.score.toFixed(5)}`).join(", ")}`);
      }
      const hit = top.findIndex((s) => s.id === photos[i].species_id);
      console.log(
        `  ${photos[i].file}: ${hit < 0 ? "not in top 5" : `#${hit + 1}`}${top[0]?.confident ? ", confident" : ""}` +
          `${top[0]?.probably ? `, probably ${top[0].probably.name}` : ""}${q.unsure ? ", subject unsure" : ""}`,
      );
      return { photo: photos[i].file, crop, whole, subjectUnsure: q.unsure, top };
    });
    console.log(`  top 5 changed by float16 storage on ${float32Differs} of ${queries.length} photos`);
    file.write(path.join(OUT, `${key}.f16`));
    result[key] = { modelVersion: space.modelVersion, rows: file.rows.length, queries };
  }

  writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        takenAt: TAKEN_AT,
        limit: LIMIT,
        detector: path.basename(BASIC_DETECTOR_MODEL_PATH),
        photos,
        species,
        spaces: result,
      },
      null,
      1,
    ) + "\n",
  );
  const credit = (p: FixturePhoto) => `${p.credit ?? "unknown"} (${p.license ?? "no licence recorded"})`;
  writeFileSync(
    path.join(OUT, "README.md"),
    [
      "# On-device matching parity fixture",
      "",
      "Written by `npm run on-device-parity -w data-pipeline` (see that script). `manifest.json` holds the photos,",
      "the candidate species and each photo's expected top 5 per model space; `<space>.f16` holds every vector",
      "(768 float16 values per row) that the manifest's row numbers point at.",
      "",
      "The photos are catalog reference photos (iNaturalist and Wikimedia Commons), downscaled, used here as test fixtures only.",
      "Variants are made from the photo named on the same line.",
      "",
      "| File | Species | Variant | Credit |",
      "| --- | --- | --- | --- |",
      ...photos.map((p) => `| ${p.file} | ${p.scientific_name} | ${p.variant} | ${credit(p)} |`),
      "",
    ].join("\n"),
  );
  console.log(`wrote ${OUT}`);
  await pool.end();
}

await main();
