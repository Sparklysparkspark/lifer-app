# Species matching on the phone

Planned 2026-12-01. Stages 2 to 5 and Compare with a species built 2026-12-01 (see Status).

## Goal

The phone suggests species for a photo with no signal and no hub, in the same vector space and with the
same scoring as the desktop. Candidates are every species on the checklists installed on the phone
(the phone mirrors the desktop's installed regions), plus the user's own species. The hub stays the
authority when the photo syncs.

## Today

- Suggestions use BioCLIP 2 (`ID_SPACE`, `id_model_*`) when installed, else CLIP ViT-L/14
  (`suggestionVectorKind`, `packages/core/src/species/suggest.ts`). Both 768-dim, L2-normalised. The CPU
  files are dynamic int8 ONNX, about 308 MB each (`packages/core/src/config.ts`).
- Preprocessing (`inferenceWorker.ts`): EXIF rotate, 224 cover crop (lanczos3), CLIP mean/std, NCHW,
  L2. The query is also cropped to the animal by `yolov8n.onnx` (13 MB); crop and whole photo are both
  ranked and the best wins. `EMBED_PIPELINE_VERSION = 2`.
- Scoring: `rankCandidates` (pure) with photo/ref/gallery targets, a text-vector blend, occurrence
  priors (vagrant, tier, season), confidence margin, display percents, genus/family hint, relevance trim.
- The phone already downloads the CLIP text encoder from the hub (`/companion/v1/model/text`,
  `search/modelDownload.ts`, resumable, sha256, Wi-Fi gate), syncs photo vectors, and mirrors installed
  checklists (`sync/regionMirror.ts`, keyed by scientific name). Identify (`IdentifyScreen.tsx`) only
  does name search, and picks photos at `quality: 0.5`.

## Approach

1. **Model from the hub.** `GET /companion/v1/model/image` returns the hub's active suggestion model
   (the same int8 file it runs on CPU) plus the detector, and the pipeline version. Files served with
   Range support over the paired connection; the phone reuses `ensureModel`.
2. **One deduped reference store** keyed by scientific name: ref, gallery and text vectors as float16
   (decision 4), plus genus/family/order. An index endpoint lists the union of installed packs, the
   user's species and user-added ones with a hash each; the phone fetches only what changed, after
   `mirrorRegions`, and deletes orphans. A model change wipes and refetches. Seasonality rides on the
   checklist items so priors match.
3. **Shared scorer.** The pure ranking moves to `packages/shared/src/speciesRank.ts`; core re-imports it,
   so the desktop doesn't change.
4. **Preprocessing parity.** Pure maths (normalise, letterbox, YOLO decode and NMS, crop rect) in shared;
   pixels from a small Expo native module (`image-pixels`) with EXIF orientation and high-quality
   resampling. Original asset, no re-encode. Parity is measured as cosine against desktop vectors.
5. **Foreground only.** Run after the user picks a photo; load the session lazily, release after 60 s
   idle; int8 on the CPU execution provider.
6. **Hub is the authority.** Phone suggestions are provisional; the hub's suggestion replaces them on
   sync unless the user confirmed a species, which is never overwritten. If the hub disagrees with a
   confirmed pick, say so once.
7. **Privacy:** everything runs on the phone.

## Stages (each ships on its own)

1. Shared scorer and preprocessing maths, plus a parity harness: desktop vectors and top 5 for about 30
   fixture photos (JPEG, HEIC, rotated, grey, small distant bird). No phone UI.
2. Model delivery: hub routes, allowlist, phone download. Settings > Offline identification (size,
   progress, Wi-Fi only, delete). Benchmark CPU vs CoreML.
3. Reference vectors: index and batch endpoints, phone store, incremental sync, storage line in Settings.
4. On-device identify: native pixels, detector crop, embed, rank; Identify shows suggestions. Parity
   tests green first.
5. Reconcile with the hub.

Mockups before stage 2 and 4 UI: Identify with suggestions (top pick, percent, genus hint, up to 4
alternatives, lifer verdict), matching and failure states, the Settings download card, the first-use
prompt before the model is downloaded, the hub-disagrees note, and Compare with a species below.

## Compare views (desktop parity)

- **Compare with a species** (desktop `ImportCompareView`): your photo beside the species' reference
  photos, swipe through references, pinch zooms both together, confirm or pick another species. Opens
  from any suggestion in Identify and from a photo's species in the viewer. Stage 4.
- **Compare your photos** is not planned for the phone (decided 2026-12-01).

## Sizes and performance (this library)

- Installed checklists: 6,564 distinct species (dedupe saves about 28%). BioCLIP vectors: 5,722 ref,
  20,192 gallery, 6,564 text: about 50 MB float16. The catalog-wide worst case is about
  275 MB, so only the installed union is sent.
- One-time download: 308 MB model + 13 MB detector, Wi-Fi by default.
- Target 4 s or less per photo on an iPhone 13 / Pixel 7 (two ViT-L passes plus YOLO); scoring about
  0.5 s. Peak memory about 600 MB: not offered under 4 GB of RAM.

## Risks

- Resize parity, mostly Android: fall back to a bounded native decode plus the final resize in shared
  code; if needed, move the desktop onto the same shared resize and bump the pipeline version.
- Memory pressure: gate by RAM, release eagerly, fall back to name search on failure.
- The hub switching model spaces: manifest version wipes and refetches.
- Candidate sets differ from the hub's region-scoped set for GPS photos: the hub overrides on sync.

## Tests

Vector parity (cosine > 0.99, crop and whole), ranking parity (identical top 5, confidence and genus
hint), int8 vs float16 storage parity, index diff sync, resumable download, allowlist, reconcile rules.

## Decisions

1. The phone uses the hub's active suggestion model (BioCLIP 2 here) and downloads only that one.
2. Candidates are always the installed union, with priors from the mirrored region containing the
   photo's location when known.
3. int8 on the CPU first (the desktop's own file); fp16 on the Neural Engine only if the benchmark
   misses 4 s.
4. Reference vectors are stored as float16. On the stage 1 fixture, int8 with a per-vector scale
   reordered the top 5 of 2 of 30 photos with BioCLIP (9 with CLIP, 2 of them a different top pick).
   Even float16 against the desktop's float32 changes 1 of 30 per space, at score ties the ranking
   can't settle (which frame wins the text blend, the relevance cut), so stage 4's ranking parity
   compares against the fixture's float16 expectations.

## Status (2026-12-01)

- Built: hub routes (`/companion/v1/model/image`, `/model/references` index and batch, `/suggest`, checklist
  boxes and seasonality), allowlist, the `image-pixels` native module (iOS verified; Android unbuilt here),
  phone download and Settings card, reference store, on-phone matching, Identify states, Compare with a
  species, and the hub's check of phone suggestions at sync.
- Parity on the iOS simulator (BioCLIP 2 int8, 30 fixture photos): whole-photo cosine median 0.989, min
  0.969; same top pick 27 of 30, identical top 5 14 of 30. The phone's 224 px pixels alone cost little (the
  desktop runtime on the phone's pixels gives 0.994 to 0.998); the rest is the int8 runtime on iOS, which
  doesn't match the Mac's int8 kernels (not the onnxruntime version, not the optimisation level, not a
  pre-optimised graph). Crops differ when the detector falls back to tiles: the desktop re-encodes each tile
  as JPEG first. The hub's check at sync covers both. Device numbers are unverified.
- Timing in the simulator (debug JS): 0.65 s per photo (1.9 s when tiling), model load 0.5 s; ranking a
  6,564 species store (32,820 vectors) 78 ms, of which the dot products 29 ms (2.5 s in Hermes before).
  The dot products run in onnxruntime: a generated Cast and MatMul graph in double over 2,048-row float16
  blocks, bit for bit the Hermes sums. Resident while loaded: the float16 store (about 50 MB), plus a
  12 MB widened block during a ranking.
