// The Vehicles section (docs/plans/vehicles-mode.md, VEH-1): browse by any axis, search, and
// confirm or correct what each photo shows. Every route is 404 unless the account has Vehicles on.
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { pool } from "@lifer/core/db.js";
import { EMBEDDING_MODEL_VERSION } from "@lifer/core/config.js";
import { captureVectors } from "@lifer/core/species/embeddings.js";
import { embedTextVectors } from "@lifer/core/species/textEmbedding.js";
import { makePictureScorer, matchCutoff, type SearchRow } from "@lifer/shared";
import { requireAuth, requireScope } from "../auth/session.js";
import { capturesFor, userModes } from "../lib/modes.js";
import { Nullable, Open, Uuid, replies, withSchemas } from "../lib/schema.js";
import { MOVE_MAX } from "../captures/moveMode.js";
import { USER_SOURCE } from "../captures/tagSources.js";
import { syncCaptureXmpSidecarsLogged } from "../uploads/xmpSidecarSync.js";
import { VehicleKind } from "../settings/responses.js";
import { fullName, loadSubjects, normalize, type Subject } from "./catalog.js";
import {
  NONE,
  axisValues,
  groupRows,
  inGroup,
  isAxis,
  matchesWords,
  shownSubjects,
  splitFacet,
  splitQuery,
  type Axis,
  type VehicleRow,
} from "./library.js";
import { followVehicleFiles, writeSubjectTags } from "./subjectTags.js";

interface Row extends VehicleRow {
  photoId: string | null;
  width: number | null;
  height: number | null;
  kind: "image" | "video" | "audio" | null;
  durationSeconds: string | null;
  qualityRating: number | null;
  embeddingComputedAt: string | null;
}

// shortcut: groups in memory over every vehicle photo; move the grouping into SQL if 200,000 photos miss the perf baseline.
async function loadRows(userId: string, captureId?: string): Promise<Row[]> {
  const res = await pool.query<Row>(
    `SELECT c.id AS "captureId", c.current_photo_id AS "photoId", p.width, p.height, p.kind,
            p.duration_seconds::text AS "durationSeconds", c.quality_rating AS "qualityRating",
            to_char(c.taken_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "takenAt", c.tags,
            c.trip_id AS "tripId", t.name AS "tripName", t.kind AS "tripKind",
            ce.computed_at::text AS "embeddingComputedAt",
            COALESCE((SELECT json_agg(json_build_object('subjectId', s.subject_id, 'state', s.state,
                        'source', s.source, 'confidence', s.confidence) ORDER BY s.confidence DESC NULLS FIRST)
                      FROM capture_vehicle_subjects s WHERE s.capture_id = c.id), '[]') AS subjects
       FROM ${capturesFor(["vehicles"])} c
       LEFT JOIN photos p ON p.id = c.current_photo_id
       LEFT JOIN trips t ON t.id = c.trip_id
       LEFT JOIN capture_embeddings ce ON ce.capture_id = c.id AND ce.model_version = $2
      WHERE c.user_id = $1 AND ($3::uuid IS NULL OR c.id = $3)
      ORDER BY c.taken_at DESC NULLS LAST, c.id`,
    [userId, EMBEDDING_MODEL_VERSION, captureId ?? null],
  );
  return res.rows;
}

type Suggested = { tag: string; sources: { source: string; name: string | null }[] };

/** Connected apps' suggested facet tags on these photos, by photo, with each app's own name. */
async function suggestedTags(userId: string, rows: readonly Row[]): Promise<Map<string, Suggested[]>> {
  const res = await pool.query<{ capture_id: string } & Suggested>(
    `SELECT s.capture_id, s.tag,
            json_agg(json_build_object('source', s.source, 'name', k.name) ORDER BY s.source) AS sources
       FROM capture_tag_sources s
       JOIN captures_all c ON c.id = s.capture_id
       LEFT JOIN api_keys k ON k.user_id = s.user_id
        AND (s.source = 'app:' || k.plugin_id OR s.source = 'key:' || k.id::text)
      WHERE s.capture_id = ANY($1::uuid[]) AND s.user_id = $2 AND s.state = 'suggested' AND NOT s.tag = ANY(c.tags)
      GROUP BY s.capture_id, s.tag ORDER BY s.tag`,
    [rows.map((r) => r.captureId), userId],
  );
  const out = new Map<string, Suggested[]>();
  for (const { capture_id, ...s } of res.rows) out.set(capture_id, [...(out.get(capture_id) ?? []), s]);
  return out;
}

// Gallery search's picture matching (gallery/searchRank.ts), over vehicle photos.
const scorePictures = makePictureScorer(
  (texts) => embedTextVectors(texts),
  (rows) =>
    captureVectors(
      pool,
      "capture_embeddings",
      EMBEDDING_MODEL_VERSION,
      rows.map((r) => ({ capture_id: r.capture_id, computed_at: r.embedding_computed_at })),
    ),
);

/** The rows a query finds: every word it knows must match, and the rest must describe the picture.
 *  Without the picture model, a description finds nothing rather than everything. */
async function search(rows: Row[], q: string, byId: ReadonlyMap<string, Subject>): Promise<Row[]> {
  if (!q.trim()) return rows;
  const { words, picture } = splitQuery(q, rows, byId);
  const named = rows.filter((r) => matchesWords(r, words, byId));
  if (!picture || named.length === 0) return named;
  const asSearch = named.map((r) => ({ capture_id: r.captureId, embedding_computed_at: r.embeddingComputedAt }));
  const scores = await scorePictures(picture, asSearch as unknown as SearchRow[]).catch(() => null);
  if (!scores) return [];
  const cutoff = matchCutoff(scores.map((score) => ({ score })));
  return named.filter((_, i) => (scores[i] ?? -1) >= cutoff);
}

async function context(userId: string, q: string | undefined, captureId?: string) {
  const [rows, subjects] = await Promise.all([loadRows(userId, captureId), loadSubjects(userId)]);
  const byId = new Map(subjects.map((s) => [s.id, s]));
  return { rows: await search(rows, q ?? "", byId), all: rows, byId };
}

const AxisParam = Type.String({
  maxLength: 140,
  description: "kind, make, model, variant, year, trip or facet:<name>",
});

const SubjectChip = Type.Object({
  subjectId: Uuid(),
  name: Type.String({ description: "How people say it: make or maker with the model" }),
  kind: VehicleKind,
  state: Type.Enum(["suggested", "confirmed"]),
  source: Type.Enum(["folder", "keyword", "picture", "user", "app"]),
  confidence: Nullable(Type.Number()),
});

const VehiclePhoto = Type.Object({
  captureId: Uuid(),
  photoId: Nullable(Uuid()),
  width: Nullable(Type.Integer()),
  height: Nullable(Type.Integer()),
  kind: Nullable(Type.Enum(["image", "video", "audio"])),
  durationSeconds: Nullable(Type.String()),
  qualityRating: Nullable(Type.Integer()),
  takenAt: Nullable(Type.String()),
  tags: Type.Array(Type.String(), { description: "Facets are 'Name|value'" }),
  subjects: Type.Array(SubjectChip),
  suggestedTags: Type.Array(
    Type.Object({
      tag: Type.String({ description: "A facet tag a connected app suggested, not on the photo yet" }),
      sources: Type.Array(
        Type.Object({ source: Type.String(), name: Nullable(Type.String({ description: "The app's own name" })) }),
      ),
    }),
  ),
  // The event it's in, for Apply to the event.
  event: Nullable(Type.Object({ id: Uuid(), name: Type.String() })),
  groupValue: Type.Optional(Type.String({ description: "Its value on the `then` axis" })),
  groupLabel: Type.Optional(Type.String()),
});

const Group = Type.Object({
  value: Type.String({ description: "'none' for photos with no value on the axis" }),
  label: Type.String(),
  count: Type.Integer(),
  photoId: Nullable(Uuid()),
});

const CatalogEntry = Type.Object({
  id: Uuid(),
  name: Type.String(),
  kind: VehicleKind,
  level: Type.String(),
  own: Type.Boolean({ description: "The user's own entry" }),
});

export async function vehicleRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  // After requireAuth: Vehicles off means the section isn't there.
  fastify.addHook("preHandler", async (request, reply) => {
    if (request.user && !(await userModes(request.user.id)).includes("vehicles"))
      return reply.code(404).send({ error: "Not found" });
  });

  // One axis's groups, for the group list and value autocomplete; with the facets in use.
  app.get(
    "/vehicles/groups",
    {
      preValidation: requireAuth,
      schema: {
        querystring: Type.Object({ by: AxisParam, q: Type.Optional(Type.String({ maxLength: 200 })) }),
        response: replies(
          Type.Object({
            total: Type.Integer({ description: "Vehicle photos the search finds" }),
            facets: Type.Array(Type.String(), { description: "Every facet name on the user's vehicle photos" }),
            groups: Type.Array(Group),
          }),
        ),
      },
    },
    async (request, reply) => {
      const { by, q } = request.query;
      if (!isAxis(by)) return reply.code(400).send({ error: "Unknown grouping" });
      const { rows, all, byId } = await context(request.user!.id, q);
      const photoOf = new Map(rows.map((r) => [r.captureId, r.photoId]));
      const facets = [...new Set(all.flatMap((r) => r.tags.flatMap((t) => splitFacet(t)?.facet ?? [])))].sort();
      const groups = groupRows(rows, by, byId).map(({ captureId, ...g }) => ({
        ...g,
        photoId: photoOf.get(captureId) ?? null,
      }));
      return { total: rows.length, facets, groups };
    },
  );

  // The photos in one group (or all), ordered by their group on a second axis.
  app.get(
    "/vehicles/photos",
    {
      preValidation: requireAuth,
      schema: {
        querystring: Type.Object({
          q: Type.Optional(Type.String({ maxLength: 200 })),
          captureId: Type.Optional(Uuid({ description: "Just this photo, for the viewer's chips" })),
          by: Type.Optional(AxisParam),
          value: Type.Optional(Type.String({ maxLength: 300 })),
          then: Type.Optional(AxisParam),
          offset: Type.Optional(Type.Integer({ minimum: 0 })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 2000 })),
        }),
        response: replies(Type.Object({ total: Type.Integer(), items: Type.Array(VehiclePhoto) })),
      },
    },
    async (request, reply) => {
      const { q, captureId, by, value, then, offset = 0, limit = 500 } = request.query;
      if ((by && !isAxis(by)) || (then && !isAxis(then))) return reply.code(400).send({ error: "Unknown grouping" });
      const { rows, byId } = await context(request.user!.id, q, captureId);
      let picked = by && value != null ? rows.filter((r) => inGroup(r, by as Axis, value, byId)) : rows;
      const labels = new Map<string, { value: string; label: string }>();
      if (then) {
        // Each photo once, under its first group in group order.
        const order = groupRows(picked, then as Axis, byId);
        const rank = new Map(order.map((g, i) => [g.value, i]));
        const firstGroup = (r: Row) => {
          const values = axisValues(r, then as Axis, byId);
          return values.length === 0 ? rank.get(NONE)! : Math.min(...values.map(([v]) => rank.get(v)!));
        };
        const ranked = picked.map((r, i) => ({ r, i, g: firstGroup(r) }));
        ranked.sort((a, b) => a.g - b.g || a.i - b.i);
        for (const { r, g } of ranked) labels.set(r.captureId, order[g]);
        picked = ranked.map(({ r }) => r);
      }
      const page = picked.slice(offset, offset + limit);
      const suggested = await suggestedTags(request.user!.id, page);
      return {
        total: picked.length,
        items: page.map((r) => ({
          captureId: r.captureId,
          photoId: r.photoId,
          width: r.width,
          height: r.height,
          kind: r.kind,
          durationSeconds: r.durationSeconds,
          qualityRating: r.qualityRating,
          takenAt: r.takenAt,
          tags: r.tags,
          suggestedTags: suggested.get(r.captureId) ?? [],
          event: r.tripKind === "event" && r.tripId ? { id: r.tripId, name: r.tripName ?? "" } : null,
          // A confirmed answer hides the suggestions, which come back if it's taken back.
          subjects: shownSubjects(r).flatMap((s) => {
            const subject = byId.get(s.subjectId);
            if (!subject || s.state === "rejected") return [];
            return [{ ...s, state: s.state, name: fullName(subject, byId), kind: subject.kind }];
          }),
          ...(then && {
            groupValue: labels.get(r.captureId)?.value,
            groupLabel: labels.get(r.captureId)?.label,
          }),
        })),
      };
    },
  );

  // The catalog, for picking what a photo shows: names, makes and synonyms by prefix.
  app.get(
    "/vehicles/catalog",
    {
      preValidation: requireAuth,
      schema: {
        querystring: Type.Object({ q: Type.String({ maxLength: 120 }), kind: Type.Optional(VehicleKind) }),
        response: replies(Type.Object({ entries: Type.Array(CatalogEntry) })),
      },
    },
    async (request) => {
      const subjects = await loadSubjects(request.user!.id);
      const byId = new Map(subjects.map((s) => [s.id, s]));
      const words = normalize(request.query.q).split(" ").filter(Boolean);
      const entries = subjects
        .filter((s) => !request.query.kind || s.kind === request.query.kind)
        .map((s) => ({ s, name: fullName(s, byId), text: normalize([fullName(s, byId), ...s.synonyms].join(" ")) }))
        .filter(({ text }) => words.every((w) => text.split(" ").some((t) => t.startsWith(w))))
        .sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name))
        .slice(0, 40);
      return {
        entries: entries.map(({ s, name }) => ({
          id: s.id,
          name,
          kind: s.kind,
          level: s.level,
          own: s.ownerUserId != null,
        })),
      };
    },
  );

  // A user's own entry (a new model, a one-off race car), under a catalog entry or on its own.
  app.post(
    "/vehicles/catalog",
    {
      preValidation: requireScope("photos.write"),
      schema: {
        body: Type.Object(
          {
            kind: VehicleKind,
            name: Type.String({ minLength: 1, maxLength: 120 }),
            parentId: Type.Optional(Uuid()),
          },
          { additionalProperties: false },
        ),
        response: replies(CatalogEntry),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { kind, parentId } = request.body;
      const name = request.body.name.trim();
      if (!name) return reply.code(400).send({ error: "Type a name" });
      const parent = parentId
        ? (
            await pool.query<{ kind: string; level: string }>(
              `SELECT kind, level FROM vehicle_subjects WHERE id = $1 AND (owner_user_id IS NULL OR owner_user_id = $2)`,
              [parentId, userId],
            )
          ).rows[0]
        : null;
      if (parentId && (!parent || parent.kind !== kind)) return reply.code(400).send({ error: "Unknown make" });
      const level = parent
        ? ({ make: "model", manufacturer: "family", family: "variant" }[parent.level] ?? "variant")
        : { car: "make", aircraft: "manufacturer", boat: "type", train: "manufacturer" }[kind];
      const res = await pool.query<{ id: string }>(
        `INSERT INTO vehicle_subjects (kind, parent_id, level, name, source, owner_user_id)
         VALUES ($1, $2, $3, $4, 'user', $5)
         ON CONFLICT (kind, parent_id, lower(name), owner_user_id) DO UPDATE SET name = vehicle_subjects.name
         RETURNING id`,
        [kind, parentId ?? null, level, name, userId],
      );
      const subjects = await loadSubjects(userId);
      const subject = subjects.find((s) => s.id === res.rows[0].id)!;
      return {
        id: subject.id,
        name: fullName(subject, new Map(subjects.map((s) => [s.id, s]))),
        kind,
        level,
        own: true,
      };
    },
  );

  // Turns down a connected app's suggested tag (a re-send doesn't bring it back), or with restore
  // makes it that app's suggestion again (Undo of the reject, or of accepting it as a tag).
  app.post(
    "/vehicles/photos/suggestion",
    {
      preValidation: requireScope("photos.write"),
      schema: {
        body: Type.Object(
          {
            captureId: Uuid(),
            tag: Type.String({ minLength: 3, maxLength: 500 }),
            action: Type.Enum(["reject", "restore"]),
            sources: Type.Optional(
              Type.Array(Type.String({ pattern: "^(app|key):.{1,200}$" }), {
                maxItems: 20,
                description: "For restore",
              }),
            ),
          },
          { additionalProperties: false },
        ),
        response: replies(Type.Object({ sources: Type.Array(Type.String(), { description: "Send to restore" }) })),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { captureId, tag, action, sources = [] } = request.body;
      const mine = await pool.query(`SELECT 1 FROM ${capturesFor(["vehicles"])} c WHERE id = $1 AND user_id = $2`, [
        captureId,
        userId,
      ]);
      if (mine.rows.length === 0) return reply.code(404).send({ error: "Photo not found" });
      if (action === "reject") {
        const res = await pool.query<{ source: string }>(
          `UPDATE capture_tag_sources SET state = 'rejected', updated_at = now()
            WHERE capture_id = $1 AND tag = $2 AND state = 'suggested' RETURNING source`,
          [captureId, tag],
        );
        return { sources: res.rows.map((r) => r.source) };
      }
      // Restore: off the photo again if accepting put it there, and the user's claim on it goes.
      const res = await pool.query<{ changed: boolean }>(
        `WITH mine AS (DELETE FROM capture_tag_sources WHERE capture_id = $1 AND tag = $2 AND source = $4),
              back AS (INSERT INTO capture_tag_sources (capture_id, user_id, tag, source, state)
                       SELECT $1, $3, $2, s, 'suggested' FROM unnest($5::text[]) s
                       ON CONFLICT (capture_id, source, tag) DO UPDATE SET state = 'suggested', updated_at = now())
         UPDATE captures_all SET tags = array_remove(tags, $2) WHERE id = $1 AND $2 = ANY(tags) RETURNING true AS changed`,
        [captureId, tag, userId, USER_SOURCE, sources],
      );
      if (res.rows.length > 0) await syncCaptureXmpSidecarsLogged(userId, captureId);
      return { sources };
    },
  );

  // Confirm, reject or take back what photos show. Confirming one vehicle takes back any other
  // confirmed on the same photo. Confirming writes its make and model as keywords; taking it back
  // removes them. Files follow in the background, however many photos.
  app.post(
    "/vehicles/photos/subject",
    {
      preValidation: requireScope("photos.write"),
      schema: {
        body: Type.Object(
          {
            captureIds: Type.Array(Uuid(), { minItems: 1, maxItems: MOVE_MAX }),
            subjectId: Uuid(),
            action: Type.Enum(["confirm", "reject", "reset", "restore"], {
              description:
                "reset is Undo: a suggestion again, or gone if the user added it. restore is Undo of a take-back: confirm, keeping the others",
            }),
          },
          { additionalProperties: false },
        ),
        response: replies(
          Open({
            updated: Type.Integer(),
            confirmed: Type.Optional(
              Type.Array(Uuid(), { description: "Photos it wasn't confirmed on before: reset these to undo" }),
            ),
            replaced: Type.Optional(
              Type.Array(Type.Object({ subjectId: Uuid(), captureIds: Type.Array(Uuid()) }), {
                description: "Vehicles a confirm took back: restore these to undo",
              }),
            ),
          }),
        ),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { captureIds, subjectId, action } = request.body;
      const known = await pool.query(
        `SELECT 1 FROM vehicle_subjects WHERE id = $1 AND (owner_user_id IS NULL OR owner_user_id = $2)`,
        [subjectId, userId],
      );
      if (known.rows.length === 0) return reply.code(404).send({ error: "Unknown vehicle" });
      const mine = `SELECT id FROM ${capturesFor(["vehicles"])} c WHERE id = ANY($1::uuid[]) AND user_id = $2`;
      // Only photos it was or becomes confirmed on change their keywords and folders.
      const wasConfirmed = (
        await pool.query<{ capture_id: string }>(
          `SELECT capture_id FROM capture_vehicle_subjects
            WHERE capture_id IN (${mine}) AND subject_id = $3 AND state = 'confirmed'`,
          [captureIds, userId, subjectId],
        )
      ).rows.map((r) => r.capture_id);
      // One vehicle per photo: a confirm takes back the others, as reset would.
      const taken =
        action === "confirm"
          ? (
              await pool.query<{ capture_id: string; subject_id: string }>(
                `WITH gone AS (DELETE FROM capture_vehicle_subjects
                                WHERE capture_id IN (${mine}) AND subject_id <> $3 AND state = 'confirmed' AND source = 'user'
                                RETURNING capture_id, subject_id),
                      back AS (UPDATE capture_vehicle_subjects SET state = 'suggested', updated_at = now()
                                WHERE capture_id IN (${mine}) AND subject_id <> $3 AND state = 'confirmed' AND source <> 'user'
                                RETURNING capture_id, subject_id)
                 SELECT * FROM gone UNION ALL SELECT * FROM back`,
                [captureIds, userId, subjectId],
              )
            ).rows
          : [];
      const replaced = new Map<string, string[]>();
      for (const r of taken) replaced.set(r.subject_id, [...(replaced.get(r.subject_id) ?? []), r.capture_id]);
      const res =
        action === "reset"
          ? await pool.query<{ capture_id: string }>(
              `WITH gone AS (DELETE FROM capture_vehicle_subjects
                              WHERE capture_id IN (${mine}) AND subject_id = $3 AND source = 'user' RETURNING capture_id),
                    back AS (UPDATE capture_vehicle_subjects SET state = 'suggested', updated_at = now()
                              WHERE capture_id IN (${mine}) AND subject_id = $3 AND source <> 'user' RETURNING capture_id)
               SELECT capture_id FROM gone UNION ALL SELECT capture_id FROM back`,
              [captureIds, userId, subjectId],
            )
          : await pool.query<{ capture_id: string }>(
              `INSERT INTO capture_vehicle_subjects (capture_id, subject_id, state, source)
               SELECT id, $3, $4, 'user' FROM (${mine}) c
               ON CONFLICT (capture_id, subject_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()
               RETURNING capture_id`,
              [captureIds, userId, subjectId, action === "reject" ? "rejected" : "confirmed"],
            );
      const confirming = action === "confirm" || action === "restore";
      const changed = confirming ? res.rows.map((r) => r.capture_id) : wasConfirmed;
      const retagged = new Set<string>();
      for (const [old, ids] of replaced) for (const id of await writeSubjectTags(userId, ids, old)) retagged.add(id);
      for (const id of await writeSubjectTags(userId, changed, subjectId)) retagged.add(id);
      void followVehicleFiles(userId, [...retagged], [...new Set([...changed, ...taken.map((r) => r.capture_id)])]);
      const before = new Set(wasConfirmed);
      return {
        updated: res.rows.length,
        ...(confirming && { confirmed: changed.filter((id) => !before.has(id)) }),
        ...(action === "confirm" && {
          replaced: [...replaced].map(([id, ids]) => ({ subjectId: id, captureIds: ids })),
        }),
      };
    },
  );
}
