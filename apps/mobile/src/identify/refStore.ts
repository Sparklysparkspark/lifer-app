// The species a phone photo can be matched against, as the hub's active model sees them: each
// species' reference, gallery and text vectors as float16 in one blob, plus its genus, family and
// order for the genus hint. The set is the hub's union of installed checklists and the person's own
// species; only species whose hash changed are fetched again, and a different model wipes the lot.
import { ID_SPACE, CLIP_SPACE, type CandidateEntry, type RankSpecies, type VectorSpace } from "@lifer/shared";
import type { Db } from "../store/db";
import { deleteMeta, getMeta, setMeta } from "../store/meta";
import { fromBase64, halfTable, VECTOR_BYTES, VECTOR_DIM } from "../search/vectorStore";
import { inBatches, settled, yieldNow } from "../sync/yield";

const KEY = "id.refs";
/** Names per batch request: the hub caps it at 200 (and the desktop listener's body at 64 KB). */
export const REF_BATCH = 200;

export interface RefState {
  modelVersion: string;
  complete: boolean;
}

export interface RefIndex {
  space: "id" | "clip" | null;
  modelVersion: string | null;
  species: { name: string; hash: string }[];
}

export interface RefItem {
  name: string;
  hash: string;
  commonName: string | null;
  genus: string | null;
  family: string | null;
  order: string | null;
  taxonClass: string | null;
  refLicense: string | null;
  ref: string | null;
  gallery: string[];
  galleryLicenses: (string | null)[];
  text: string | null;
}

export interface RefSyncDeps {
  db: Db;
  api: { get<T>(path: string, timeoutMs?: number): Promise<T>; post<T>(path: string, body: unknown): Promise<T> };
  allowed: () => Promise<boolean>;
  onProgress?: (done: number, total: number) => void;
}

export const spaceFor = (space: string | null | undefined): VectorSpace => (space === "clip" ? CLIP_SPACE : ID_SPACE);

export const loadRefState = (db: Db): Promise<RefState | null> => getMeta<RefState>(db, KEY);

export async function clearRefs(db: Db): Promise<void> {
  await db.run("DELETE FROM ref_species");
  await deleteMeta(db, KEY);
}

/** Species stored and the bytes their vectors take. */
export async function refStats(db: Db): Promise<{ species: number; bytes: number }> {
  const r = await db.get<{ n: number; b: number | null }>(
    "SELECT count(*) AS n, sum(length(vecs)) AS b FROM ref_species",
  );
  return { species: Number(r?.n ?? 0), bytes: Number(r?.b ?? 0) };
}

/** One species' vectors packed as ref, gallery..., text; a vector of the wrong size is left out. */
function packItem(i: RefItem): { vecs: Uint8Array; hasRef: boolean; gallery: number; hasText: boolean } {
  const ok = (b64: string | null) => {
    if (!b64) return null;
    const v = fromBase64(b64);
    return v.length === VECTOR_BYTES ? v : null;
  };
  const ref = ok(i.ref);
  const gallery = i.gallery
    .map(ok)
    .filter((v): v is Uint8Array => v !== null)
    .slice(0, MAX_GALLERY);
  const text = ok(i.text);
  const parts = [ref, ...gallery, text].filter((v): v is Uint8Array => v !== null);
  const vecs = new Uint8Array(parts.length * VECTOR_BYTES);
  parts.forEach((p, k) => vecs.set(p, k * VECTOR_BYTES));
  return { vecs, hasRef: !!ref, gallery: gallery.length, hasText: !!text };
}

export async function applyRefItems(db: Db, items: RefItem[]): Promise<void> {
  await inBatches(items, 50, (batch) =>
    db.tx(async () => {
      for (const i of batch) {
        const p = packItem(i);
        await db.run(
          `INSERT OR REPLACE INTO ref_species (name, hash, common_name, genus, family, taxon_order, taxon_class, ref_license,
             gallery_licenses, has_ref, gallery, has_text, vecs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            i.name,
            i.hash,
            i.commonName,
            i.genus,
            i.family,
            i.order,
            i.taxonClass,
            i.refLicense,
            JSON.stringify(i.galleryLicenses.slice(0, p.gallery)),
            p.hasRef ? 1 : 0,
            p.gallery,
            p.hasText ? 1 : 0,
            p.vecs,
          ],
        );
      }
    }),
  );
}

/**
 * Brings the store up to the hub's index for `modelVersion` (the model on the phone): orphans go,
 * changed and new species come in batches. Another model on the hub than the phone's returns
 * incomplete; the caller fetches the model first. Throws like the hub client does.
 */
export async function syncReferences(
  d: RefSyncDeps,
  modelVersion: string,
): Promise<{ complete: boolean; changed: number }> {
  const index = await d.api.get<RefIndex>("/companion/v1/model/references", 60_000);
  if (!index.modelVersion || index.modelVersion !== modelVersion) return { complete: false, changed: 0 };
  let state = await loadRefState(d.db);
  let changed = 0;
  if (state?.modelVersion !== modelVersion) {
    if (state) changed++;
    await clearRefs(d.db);
    state = { modelVersion, complete: false };
    await setMeta(d.db, KEY, state);
  }
  const want = new Map(index.species.map((s) => [s.name, s.hash]));
  const have = await d.db.all<{ name: string; hash: string }>("SELECT name, hash FROM ref_species");
  const gone = have.filter((h) => !want.has(h.name)).map((h) => h.name);
  await inBatches(gone, 200, (batch) =>
    d.db.run(`DELETE FROM ref_species WHERE name IN (${batch.map(() => "?").join(",")})`, batch),
  );
  changed += gone.length;
  const kept = new Map(have.map((h) => [h.name, h.hash]));
  const todo = index.species.filter((s) => kept.get(s.name) !== s.hash).map((s) => s.name);
  if (todo.length === 0) {
    await setMeta(d.db, KEY, { modelVersion, complete: true });
    return { complete: true, changed };
  }
  if (state.complete) await setMeta(d.db, KEY, { modelVersion, complete: false });
  for (let at = 0; at < todo.length; at += REF_BATCH) {
    d.onProgress?.(at, todo.length);
    if (!(await d.allowed())) return { complete: false, changed };
    await settled();
    const names = todo.slice(at, at + REF_BATCH);
    const reply = await d.api.post<{ modelVersion: string | null; items: RefItem[] }>(
      "/companion/v1/model/references",
      { names },
    );
    // The hub switched models mid-sync: the next refresh fetches the new model first.
    if (reply.modelVersion !== modelVersion) return { complete: false, changed };
    await applyRefItems(d.db, reply.items);
    changed += reply.items.length;
  }
  d.onProgress?.(todo.length, todo.length);
  await setMeta(d.db, KEY, { modelVersion, complete: true });
  return { complete: true, changed };
}

/** shortcut: a species keeps at most this many gallery vectors, plenty for the hub's galleries today. */
export const MAX_GALLERY = 64;

/** One stored species: its names and taxonomy, and its vectors still as float16 bytes. */
export interface StoredSpecies {
  species: Omit<RankSpecies, "ref_embedding" | "gallery_embeddings" | "text_embedding">;
  vecs: Uint8Array;
  hasRef: boolean;
  gallery: number;
  hasText: boolean;
}

/** Every stored species, its id the scientific name (the phone has no hub ids). */
export async function loadStored(db: Db): Promise<StoredSpecies[]> {
  const out: StoredSpecies[] = [];
  let after = "";
  for (;;) {
    const rows = await db.all<{
      name: string;
      common_name: string | null;
      genus: string | null;
      family: string | null;
      taxon_order: string | null;
      taxon_class: string | null;
      ref_license: string | null;
      gallery_licenses: string;
      has_ref: number;
      gallery: number;
      has_text: number;
      vecs: Uint8Array;
    }>("SELECT * FROM ref_species WHERE name > ? ORDER BY name LIMIT 500", [after]);
    if (rows.length === 0) break;
    for (const r of rows)
      out.push({
        species: {
          species_id: r.name,
          scientific_name: r.name,
          common_name: r.common_name,
          genus: r.genus,
          family: r.family,
          taxon_order: r.taxon_order,
          taxon_class: r.taxon_class,
          ref_license: r.ref_license,
          gallery_licenses: JSON.parse(r.gallery_licenses) as (string | null)[],
        },
        vecs: r.vecs,
        hasRef: r.has_ref === 1,
        gallery: r.gallery,
        hasText: r.has_text === 1,
      });
    after = rows[rows.length - 1].name;
    await yieldNow();
  }
  return out;
}

/**
 * Candidates for one photo. The ranking only ever takes dot products of the photo's vectors with
 * the stored ones, so each stored vector is replaced by its dot products with the photo's vectors,
 * worked out in one pass over the float16 bytes, and the photo's vectors by unit axes: the
 * ranking's cosine of the two is exactly that dot product. Hermes then reads 30,000 vectors once.
 */
export function projected(
  stored: StoredSpecies[],
  frames: ArrayLike<number>[],
): { species: RankSpecies[]; frames: Float32Array[] } {
  if (frames.length < 1 || frames.length > 2) throw new Error("A photo ranks from one or two vectors");
  const half = halfTable();
  const k = frames.length;
  let total = 0;
  for (const s of stored) total += s.vecs.length / VECTOR_BYTES;
  const dots = new Float32Array(total * k);
  let row = 0;
  const q0 = Float32Array.from(frames[0] ?? []);
  const q1 = Float32Array.from(frames[1] ?? frames[0] ?? []);
  for (const s of stored) {
    // Little-endian float16 pairs; a blob at an odd offset is copied so it can be read as 16-bit values.
    const b = s.vecs.byteOffset % 2 ? s.vecs.slice() : s.vecs;
    const h = new Uint16Array(b.buffer, b.byteOffset, b.length / 2);
    const n = h.length / VECTOR_DIM;
    for (let v = 0; v < n; v++, row++) {
      const at = v * VECTOR_DIM;
      let d0 = 0;
      let d1 = 0;
      for (let i = 0; i < VECTOR_DIM; i++) {
        const x = half[h[at + i]];
        d0 += q0[i] * x;
        d1 += q1[i] * x;
      }
      dots[row * k] = d0;
      if (k > 1) dots[row * k + 1] = d1;
    }
  }
  row = 0;
  const species = stored.map((s) => {
    const at = (slot: number) => dots.subarray((row + slot) * k, (row + slot + 1) * k);
    const g0 = s.hasRef ? 1 : 0;
    const out: RankSpecies = {
      ...s.species,
      ref_embedding: s.hasRef ? at(0) : null,
      gallery_embeddings: Array.from({ length: s.gallery }, (_, j) => at(g0 + j)),
      text_embedding: s.hasText ? at(g0 + s.gallery) : null,
    };
    row += s.vecs.length / VECTOR_BYTES;
    return out;
  });
  return { species, frames: frames.map((_, f) => Float32Array.from({ length: k }, (_, j) => (j === f ? 1 : 0))) };
}

interface Box {
  key: string;
  area: number;
}

/** The mirrored checklist whose outline boxes hold the point, the smallest (most specific) first. */
export async function regionAtPoint(db: Db, lat: number, lon: number): Promise<string | null> {
  const rows = await db.all<{ key: string; boxes: string }>("SELECT key, boxes FROM regions WHERE boxes IS NOT NULL");
  // shortcut: outline boxes, not the outlines themselves, so a point in a neighbour's box corner can
  // pick it; the hub, with the real outline, corrects the pick at sync.
  const hits: Box[] = [];
  for (const r of rows) {
    const boxes = JSON.parse(r.boxes) as number[][];
    const inside = boxes.filter(([x0, y0, x1, y1]) => lon >= x0 && lon <= x1 && lat >= y0 && lat <= y1);
    if (inside.length)
      hits.push({ key: r.key, area: Math.min(...inside.map(([x0, y0, x1, y1]) => (x1 - x0) * (y1 - y0))) });
  }
  hits.sort((a, b) => a.area - b.area);
  return hits[0]?.key ?? null;
}

/** Candidates with the priors of the region the photo was taken in, when known (the hub's rule). */
export async function candidateEntries(
  db: Db,
  species: RankSpecies[],
  regionKey: string | null,
): Promise<CandidateEntry[]> {
  const priors = new Map<string, { vagrant: number; tier: string | null; seasonality: string | null }>();
  if (regionKey)
    for (const r of await db.all<{
      scientific_name: string;
      vagrant: number;
      tier: string | null;
      seasonality: string | null;
    }>("SELECT scientific_name, vagrant, tier, seasonality FROM region_species WHERE region_key = ?", [regionKey]))
      priors.set(r.scientific_name, r);
  return species.map((s) => {
    const p = priors.get(s.scientific_name);
    return {
      species: s,
      is_vagrant: p ? p.vagrant === 1 : null,
      local_tier: p?.tier ?? null,
      seasonality: p?.seasonality ? (JSON.parse(p.seasonality) as number[]) : null,
    };
  });
}
