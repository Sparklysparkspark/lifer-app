// Facet tags a connected app sends (public import API). Each app (source) only ever replaces its own
// rows on a photo. The user's own facet tags (source USER_SOURCE) and tags they turned down
// (rejected) win; a facet tag with no row at all (read from a file) is adopted by the app that sends it.
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { FACET_KEYS, facetTag, facetValueProblem, type FacetKey } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";
import { syncCaptureXmpSidecarsLogged } from "../uploads/xmpSidecarSync.js";
import { linkSubjectsFromTags } from "../vehicles/subjectTags.js";

export const MAX_SOURCE_TAGS = 200;
/** The source of a facet tag the user added, kept or removed in Lifer. Apps' sources have a prefix. */
export const USER_SOURCE = "user";
/** Internal sources: names in a file's MWG face regions, and a Lightroom catalogue's named faces. */
export const FILE_SOURCE = "file";
export const LIGHTROOM_SOURCE = "lightroom";
/** SQL regex for a facet tag, so user edits mark only tags an app could send. */
export const FACET_TAG_SQL_RE = `^(${FACET_KEYS.join("|")})\\|`;
const Fraction = Type.Number({ minimum: 0, maximum: 1 });

export const SourceTag = Type.Object(
  {
    // Unsafe keeps the schema and types it as FacetKey; a union over a mapped array types as never.
    facet: Type.Unsafe<FacetKey>(
      Type.Union(
        FACET_KEYS.map((k) => Type.Literal(k)),
        { description: "Event, Team, Player, Number, Car, Make, Model or Class" },
      ),
    ),
    value: Type.String({
      minLength: 1,
      maxLength: 400,
      description: "Free text, trimmed, 1 to 200 characters, no | or control characters",
    }),
    state: Type.Union([Type.Literal("confirmed"), Type.Literal("suggested")], {
      description: "confirmed joins the photo's tags (and its XMP); suggested is only offered to the user",
    }),
    region: Type.Optional(
      Type.Object(
        { x: Fraction, y: Fraction, w: Fraction, h: Fraction },
        {
          additionalProperties: false,
          description: "Top-left corner and size as fractions 0 to 1 of the upright photo",
        },
      ),
    ),
  },
  { additionalProperties: false },
);
export const SourceTags = Type.Array(SourceTag, { maxItems: MAX_SOURCE_TAGS });
export type SourceTagInput = Static<typeof SourceTag>;

export const TagResult = Type.Object({
  facet: Type.String(),
  value: Type.String({ description: "As stored, trimmed" }),
  state: Type.Union([Type.Literal("confirmed"), Type.Literal("suggested")]),
  result: Type.Union([Type.Literal("added"), Type.Literal("already"), Type.Literal("rejected")], {
    description:
      "added: new on the photo; already: the photo had it (a suggestion for a tag it already has is dropped); rejected: the user turned it down earlier",
  }),
});
export type TagResultRow = Static<typeof TagResult>;

/** Why these tags can't be used, beyond what the schema checks, or null. */
export function sourceTagsProblem(tags: SourceTagInput[]): string | null {
  if (tags.length > MAX_SOURCE_TAGS) return `At most ${MAX_SOURCE_TAGS} tags per photo.`;
  for (const t of tags) {
    const problem = facetValueProblem(t.value);
    if (problem) return `${t.facet}: ${problem}.`;
    const r = t.region;
    if (r && (r.w <= 0 || r.h <= 0 || r.x + r.w > 1 + 1e-6 || r.y + r.h > 1 + 1e-6))
      return "A region must have a size and stay inside the photo.";
  }
  return null;
}

/** A multipart `tags` field (a JSON string), checked as the JSON route checks it. */
export function parseSourceTagsField(text: string): SourceTagInput[] | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: "tags must be a JSON list" };
  }
  if (!Value.Check(SourceTags, parsed)) return { error: "tags don't match the tag format" };
  const problem = sourceTagsProblem(parsed);
  return problem ? { error: problem } : parsed;
}

/** The source of a key's tags: the paired app's id, else the key itself. Never from the body. */
export async function tagSourceOf(keyId: string): Promise<string> {
  const res = await pool.query<{ plugin_id: string | null }>(`SELECT plugin_id FROM api_keys WHERE id = $1`, [keyId]);
  const pluginId = res.rows[0]?.plugin_id;
  return pluginId ? `app:${pluginId}` : `key:${keyId}`;
}

/** Replaces `source`'s tags on one of the user's photos, in one transaction. Null when the photo
 *  isn't the user's. The photo's files are rewritten when its confirmed tags changed. */
export async function applySourceTags(
  userId: string,
  captureId: string,
  source: string,
  sent: SourceTagInput[],
): Promise<TagResultRow[] | null> {
  // One entry per tag; confirmed beats suggested when both are sent.
  const wanted = new Map<
    string,
    { facet: string; value: string; state: "confirmed" | "suggested"; region: number[] | null }
  >();
  for (const t of sent) {
    const value = t.value.trim();
    const tag = facetTag(t.facet, value);
    if (wanted.get(tag)?.state === "confirmed") continue;
    const region = t.region ? [t.region.x, t.region.y, t.region.w, t.region.h] : null;
    wanted.set(tag, { facet: t.facet, value, state: t.state, region });
  }

  const client = await pool.connect();
  let changed: boolean;
  let results: TagResultRow[];
  try {
    await client.query("BEGIN");
    const cap = await client.query<{ tags: string[] }>(
      `SELECT tags FROM captures_all WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL FOR UPDATE`,
      [captureId, userId],
    );
    if (!cap.rows[0]) {
      await client.query("ROLLBACK");
      return null;
    }
    const before = cap.rows[0].tags ?? [];
    const rows = await client.query<{ tag: string; source: string; state: string }>(
      `SELECT tag, source, state FROM capture_tag_sources WHERE capture_id = $1`,
      [captureId],
    );
    const rejected = new Set(rows.rows.filter((r) => r.state === "rejected").map((r) => r.tag));
    const usersOwn = new Set(
      rows.rows.filter((r) => r.source === USER_SOURCE && r.state === "confirmed").map((r) => r.tag),
    );
    const ownBefore = rows.rows.filter((r) => r.source === source && r.state !== "rejected");
    const confirmedByOthers = new Set(
      rows.rows.filter((r) => r.source !== source && r.state === "confirmed").map((r) => r.tag),
    );
    await client.query(
      `DELETE FROM capture_tag_sources WHERE capture_id = $1 AND source = $2 AND state <> 'rejected'`,
      [captureId, source],
    );

    const tags = new Set(before);
    results = [];
    const inserts: { tag: string; state: string; region: number[] | null }[] = [];
    for (const [tag, t] of wanted) {
      const out = { facet: t.facet, value: t.value, state: t.state };
      if (rejected.has(tag)) {
        results.push({ ...out, result: "rejected" });
        continue;
      }
      if (t.state === "confirmed") {
        const had = tags.has(tag);
        if (!usersOwn.has(tag)) inserts.push({ tag, state: "confirmed", region: t.region });
        tags.add(tag);
        results.push({ ...out, result: had ? "already" : "added" });
      }
    }
    for (const [tag, t] of wanted) {
      if (t.state !== "suggested" || rejected.has(tag)) continue;
      const out = { facet: t.facet, value: t.value, state: t.state };
      if (tags.has(tag)) {
        results.push({ ...out, result: "already" });
        continue;
      }
      const again = ownBefore.some((r) => r.tag === tag && r.state === "suggested");
      inserts.push({ tag, state: "suggested", region: t.region });
      results.push({ ...out, result: again ? "already" : "added" });
    }
    // This source's confirmed tags it no longer sends leave the photo, unless another source holds them.
    for (const r of ownBefore)
      if (r.state === "confirmed" && wanted.get(r.tag)?.state !== "confirmed" && !confirmedByOthers.has(r.tag))
        tags.delete(r.tag);

    if (inserts.length > 0)
      await client.query(
        `INSERT INTO capture_tag_sources (capture_id, user_id, tag, source, state, region)
         SELECT $1, $2, t.tag, $3, t.state, CASE WHEN jsonb_typeof(t.region) = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(t.region)::real) END
           FROM jsonb_to_recordset($4::jsonb) AS t(tag text, state text, region jsonb)`,
        [captureId, userId, source, JSON.stringify(inserts)],
      );
    const after = [...tags];
    changed = after.length !== before.length || after.some((t, i) => t !== before[i]);
    if (changed) await client.query(`UPDATE captures_all SET tags = $1 WHERE id = $2`, [after, captureId]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  if (changed) await syncCaptureXmpSidecarsLogged(userId, captureId);
  // A confirmed make or model links the vehicle photo to the catalog, as a typed one does.
  if (changed && [...wanted].some(([tag, t]) => t.state === "confirmed" && /^(Make|Model)\|/.test(tag)))
    await linkSubjectsFromTags(userId, [captureId], "app");
  return results;
}

/** A Sports photo's named faces become confirmed `Player|<Name>` tags with their boxes, replacing
 *  what `source` gave the photo before. A name that matches a player takes the player's spelling;
 *  one that can't be a tag value is left out. Callers check the photo is a Sports one. */
export async function applyFaceNames(
  userId: string,
  captureId: string,
  source: typeof FILE_SOURCE | typeof LIGHTROOM_SOURCE,
  faces: { name: string; region?: { x: number; y: number; w: number; h: number } | null }[],
): Promise<void> {
  const names = faces.map((f) => f.name.trim()).filter((n) => !facetValueProblem(n));
  const known = new Map(
    (
      await pool.query<{ name: string }>(`SELECT name FROM players WHERE user_id = $1 AND lower(name) = ANY($2)`, [
        userId,
        names.map((n) => n.toLowerCase()),
      ])
    ).rows.map((r) => [r.name.toLowerCase(), r.name]),
  );
  const tags: SourceTagInput[] = faces.flatMap((f) => {
    const value = f.name.trim();
    if (facetValueProblem(value)) return [];
    return [
      {
        facet: "Player" as SourceTagInput["facet"],
        value: known.get(value.toLowerCase()) ?? value,
        state: "confirmed" as const,
        ...(f.region && { region: f.region }),
      },
    ];
  });
  await applySourceTags(userId, captureId, source, tags.slice(0, MAX_SOURCE_TAGS));
}
