import { LEGACY_FACETS, type PhotoFacts, type VehicleKind } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";

export type VehicleFacts = NonNullable<PhotoFacts["vehicle"]>;

// Levels that name who built it; anything below is the model, family or variant.
const MAKER_LEVELS = new Set(["make", "manufacturer"]);

/** What vehicle folder levels say about each capture: its confirmed catalog entry (the earliest
 *  confirmed when there are several) read up its lineage, and its "Key|value" facet tags, the
 *  first value per key, legacy keys under today's. One query for all of them. */
export async function vehicleFacts(captureIds: readonly string[]): Promise<Map<string, VehicleFacts>> {
  const res = await pool.query<{
    id: string;
    tags: string[] | null;
    chain: { kind: VehicleKind; level: string; name: string }[] | null;
  }>(
    `WITH RECURSIVE pick AS (
       SELECT DISTINCT ON (capture_id) capture_id, subject_id
         FROM capture_vehicle_subjects
        WHERE capture_id = ANY($1::uuid[]) AND state = 'confirmed'
        ORDER BY capture_id, updated_at, subject_id
     ), chain AS (
       SELECT p.capture_id, s.parent_id, s.kind, s.level, s.name, 0 AS depth
         FROM pick p JOIN vehicle_subjects s ON s.id = p.subject_id
       UNION ALL
       SELECT ch.capture_id, s.parent_id, s.kind, s.level, s.name, ch.depth + 1
         FROM chain ch JOIN vehicle_subjects s ON s.id = ch.parent_id
        WHERE ch.depth < 8
     )
     SELECT c.id, c.tags,
            (SELECT json_agg(json_build_object('kind', ch.kind, 'level', ch.level, 'name', ch.name)
                             ORDER BY ch.depth DESC)
               FROM chain ch WHERE ch.capture_id = c.id) AS chain
       FROM captures_all c WHERE c.id = ANY($1::uuid[])`,
    [captureIds],
  );
  return new Map(
    res.rows.map((r) => {
      const chain = r.chain ?? [];
      const top = chain[0];
      const last = chain[chain.length - 1];
      const facets: Record<string, string> = {};
      for (const tag of r.tags ?? []) {
        const at = tag.indexOf("|");
        const key = tag.slice(0, at);
        if (at > 0 && at < tag.length - 1) facets[LEGACY_FACETS[key] ?? key] ??= tag.slice(at + 1);
      }
      return [
        r.id,
        {
          kind: top?.kind ?? null,
          make: top && MAKER_LEVELS.has(top.level) ? top.name : null,
          model: last && !MAKER_LEVELS.has(last.level) ? last.name : null,
          facets,
        },
      ];
    }),
  );
}
