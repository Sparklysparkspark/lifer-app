// Appearance set on one photo is the same animal in the shots taken with it: the rest of its
// sequence (same species, each shot within SEQUENCE_GAP_MS of the last) takes the values it has none
// of yet. Never over a value set, and clearing one isn't passed on.
import { pool } from "@lifer/core/db.js";

// shortcut: a gap of time alone; two animals of one species shot in the same half minute share it.
// Upgrade to the subject's place in the frame if that turns out to mislead.
export const SEQUENCE_GAP_MS = 30_000;
// How far either way a sequence is looked for; one longer than this is cut at its edges.
const REACH_MS = 15 * 60_000;

const COLUMNS = { lifeStage: "life_stage", sex: "sex", plumage: "plumage", morph: "morph" } as const;
type Field = keyof typeof COLUMNS;

/** The captures shot in one run with `captureId`: same species, chained by SEQUENCE_GAP_MS. */
export async function sequenceOf(userId: string, captureId: string): Promise<string[]> {
  const res = await pool.query<{ id: string; t: number }>(
    `SELECT o.id, extract(epoch FROM o.taken_at) * 1000 AS t
       FROM captures c JOIN captures o ON o.user_id = c.user_id AND o.species_id = c.species_id
      WHERE c.id = $1 AND c.user_id = $2 AND c.taken_at IS NOT NULL AND o.taken_at IS NOT NULL
        AND o.taken_at BETWEEN c.taken_at - make_interval(secs => $3) AND c.taken_at + make_interval(secs => $3)
      ORDER BY o.taken_at`,
    [captureId, userId, REACH_MS / 1000],
  );
  const rows = res.rows.map((r) => ({ id: r.id, t: Number(r.t) }));
  const at = rows.findIndex((r) => r.id === captureId);
  if (at < 0) return [];
  let start = at;
  while (start > 0 && rows[start]!.t - rows[start - 1]!.t <= SEQUENCE_GAP_MS) start--;
  let end = at;
  while (end < rows.length - 1 && rows[end + 1]!.t - rows[end]!.t <= SEQUENCE_GAP_MS) end++;
  return rows
    .slice(start, end + 1)
    .map((r) => r.id)
    .filter((id) => id !== captureId);
}

/** Fills each value set (not cleared) on the sequence's photos that have none; answers per field
 *  which photos took it, for Undo. */
export async function fillSequence(
  userId: string,
  captureId: string,
  values: Partial<Record<Field, string | null>>,
): Promise<Partial<Record<Field, string[]>> | undefined> {
  const set = (Object.keys(COLUMNS) as Field[]).filter((f) => typeof values[f] === "string");
  if (set.length === 0) return undefined;
  const others = await sequenceOf(userId, captureId);
  if (others.length === 0) return undefined;
  const out: Partial<Record<Field, string[]>> = {};
  for (const field of set) {
    const res = await pool.query<{ id: string }>(
      `UPDATE captures SET ${COLUMNS[field]} = $3
        WHERE user_id = $1 AND id = ANY($2::uuid[]) AND ${COLUMNS[field]} IS NULL RETURNING id`,
      [userId, others, values[field]],
    );
    if (res.rows.length > 0) out[field] = res.rows.map((r) => r.id);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
