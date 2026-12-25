// What an import does with a photo that may be a vehicle. Only for an account with Vehicles on,
// so every other account's import runs exactly as before.
import path from "node:path";
import type { VehicleKind } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";
import type { ImageSource } from "@lifer/core/species/inference.js";
import { photoVector, storeCaptureEmbedding } from "@lifer/core/species/embeddings.js";
import { userModes } from "../lib/modes.js";
import {
  facetTagsFromKeywords,
  lineage,
  loadSubjects,
  matchSubjects,
  type Subject,
  type TextMatch,
} from "./catalog.js";
import { readVehicleKind, suggestFromPicture } from "./picture.js";

/** The kinds the account files as vehicles; null while Vehicles is off. */
export async function vehicleKindsFor(userId: string): Promise<VehicleKind[] | null> {
  if (!(await userModes(userId)).includes("vehicles")) return null;
  const res = await pool.query<{ vehicle_kinds: VehicleKind[] }>(`SELECT vehicle_kinds FROM users WHERE id = $1`, [
    userId,
  ]);
  return res.rows[0]?.vehicle_kinds ?? null;
}

export interface VehicleLook {
  kinds: VehicleKind[];
  subjects: Subject[];
  /** What the file's folders and keywords name. */
  matches: TextMatch[];
  /** A model or variant named with its make or a code: a vehicle without looking at the picture. A
   *  make or vessel type alone ("Ferrari", "Ferry") still needs the picture to agree. */
  named: boolean;
  /** The kind the picture shows, when it was read and is clearly one of `kinds`. */
  kind: VehicleKind | null;
  /** The whole-photo vector the kind was read from. */
  embedding: ArrayLike<number> | null;
}

/** Folder names and keywords read against the catalog. */
export async function readVehicleText(
  userId: string,
  kinds: VehicleKind[],
  absolutePath: string,
  keywords: readonly string[],
): Promise<VehicleLook> {
  const subjects = await loadSubjects(userId);
  const folders = [...path.dirname(absolutePath).split(/[\\/]/).slice(-3), path.parse(absolutePath).name];
  const matches = matchSubjects(subjects, keywords, folders, kinds);
  const byId = new Map(subjects.map((s) => [s.id, s]));
  const named = matches.some((m) => lineage(byId.get(m.subjectId)!, byId).length > 1);
  return { kinds, subjects, matches, named, kind: null, embedding: null };
}

/** Whether a photo looks like a vehicle, for importModeFor; null while Vehicles is off. The text
 *  first; the picture only when the text names no model and there is a vector (the caller's, or,
 *  with Wildlife off, one read from `picture.image`, kept by `picture.key` for the commit). */
export async function vehicleLook(
  userId: string,
  absolutePath: string,
  keywords: readonly string[],
  picture: { vector?: ArrayLike<number> | null; image?: ImageSource; key?: string | null } = {},
): Promise<VehicleLook | null> {
  const kinds = await vehicleKindsFor(userId);
  if (!kinds) return null;
  const look = await readVehicleText(userId, kinds, absolutePath, keywords);
  if (look.named) return look;
  const vector =
    picture.vector ??
    (picture.image && !(await userModes(userId)).includes("wildlife")
      ? await photoVector("clip", picture.image, { key: picture.key, priority: "background" }).catch(() => null)
      : null);
  if (!vector) return look;
  return { ...look, kind: (await readVehicleKind(vector, kinds))?.kind ?? null, embedding: vector };
}

/** After a Vehicles capture is written: the facets its file's keywords name join its tags
 *  ("Event|Le Mans", a registration), then what it shows is suggested, the folder and keyword
 *  matches first and the picture's guess only when they name no model. */
export async function suggestForNewVehicle(
  captureId: string,
  look: VehicleLook,
  file: { tags: object; keywords: readonly string[] },
): Promise<void> {
  const raw = (file.tags as Record<string, unknown>).HierarchicalSubject;
  const hierarchical = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? [raw] : [];
  const facets = facetTagsFromKeywords(hierarchical, file.keywords);
  if (facets.length > 0)
    await pool.query(
      `UPDATE captures_all SET tags = ARRAY(SELECT DISTINCT unnest(COALESCE(tags, '{}') || $2::text[])) WHERE id = $1`,
      [captureId, facets],
    );
  for (const m of look.matches)
    await pool.query(
      `INSERT INTO capture_vehicle_subjects (capture_id, subject_id, state, source) VALUES ($1, $2, 'suggested', $3)
       ON CONFLICT DO NOTHING`,
      [captureId, m.subjectId, m.source],
    );
  if (!look.embedding) return;
  await storeCaptureEmbedding(pool, captureId, look.embedding).catch(() => {});
  if (look.named) return;
  const kind = look.kind ?? (await readVehicleKind(look.embedding, look.kinds))?.kind;
  if (!kind) return;
  const guess = await suggestFromPicture(look.embedding, kind, look.subjects, look.kinds);
  // A folder naming the make (Toyota) rules out a picture guess under another make.
  const byId = new Map(look.subjects.map((s) => [s.id, s]));
  const named = new Set(look.matches.map((m) => m.subjectId));
  const guessed = guess && byId.get(guess.subjectId);
  const fits = !guessed || named.size === 0 || lineage(guessed, byId).some((s) => named.has(s.id));
  if (guess && fits)
    await pool.query(
      `INSERT INTO capture_vehicle_subjects (capture_id, subject_id, state, source, confidence)
       VALUES ($1, $2, 'suggested', 'picture', $3) ON CONFLICT DO NOTHING`,
      [captureId, guess.subjectId, guess.confidence],
    );
}
