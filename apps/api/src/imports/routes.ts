// eBird "Download My Data" CSV import, which fills the `seen` state and keeps the checklists for
// trip matching, from one upload, as a background job. Only a "Scientific Name" column is
// required, since eBird's headers vary between export versions.
import type { FastifyInstance } from "fastify";
import { Type, type Static } from "typebox";
import { pool } from "@lifer/core/db.js";
import { log } from "@lifer/core/lib/log.js";
import { requireAuth } from "../auth/session.js";
import { createJob, type Job } from "../lib/job.js";
import { Nullable, Ok, Open, Uuid, jobStatusFields, replies, withSchemas } from "../lib/schema.js";
import { saveChecklists } from "../integrations/ebird/routes.js";
import { ebirdSpecies, parseCsv as parseCsvRows } from "../integrations/ebird/csv.js";
import { EbirdImportSummary } from "./responses.js";

const EbirdImportResult = Open({
  ...EbirdImportSummary.properties,
  checklists: Nullable(Type.Integer({ description: "Checklists kept for trip matching; null when they couldn't be" })),
  undone: Nullable(Type.Integer({ description: "Species the undo took back, once undone" })),
});
type EbirdImportResult = Static<typeof EbirdImportResult>;

const jobs = new Map<string, Job<EbirdImportResult>>();

/** One import job per user; its result (and Undo) outlives the page that started it. */
export function ebirdImportJob(userId: string): Job<EbirdImportResult> {
  let job = jobs.get(userId);
  if (!job) {
    job = createJob<EbirdImportResult>(`ebird-import-${userId}`);
    jobs.set(userId, job);
  }
  return job;
}

// Larger than any eBird life list.
const MAX_UNDO_SPECIES = 50_000;

// eBird quotes locations and comments, which may hold commas and line breaks.
function parseCsv(text: string): Record<string, string>[] {
  const [header = [], ...rest] = parseCsvRows(text);
  const keys = header.map((h) => h.trim());
  return rest.map((cells) => Object.fromEntries(keys.map((h, i) => [h, (cells[i] ?? "").trim()])));
}

export async function importRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  // Multipart: the CSV is read with request.file(), so there's no JSON body to describe.
  app.post(
    "/imports/ebird-csv",
    { preValidation: requireAuth, schema: { response: replies(Ok, 202) } },
    async (request, reply) => {
      // toBuffer throws 413 past the limit instead of holding any size in memory.
      const file = await request.file({ limits: { fileSize: 100 * 1024 * 1024 } });
      if (!file) return reply.code(400).send({ error: "No CSV file uploaded" });

      const text = (await file.toBuffer()).toString("utf-8");
      const rows = parseCsv(text);
      if (rows.length === 0 || !("Scientific Name" in rows[0])) {
        return reply.code(400).send({ error: 'CSV must have a "Scientific Name" column' });
      }
      const userId = request.user!.id;
      if (!ebirdImportJob(userId).start((ctx) => runImport(userId, text, rows, ctx.update)))
        return reply.code(409).send({ error: "An eBird import is already running." });
      return reply.code(202).send({ ok: true });
    },
  );

  app.get(
    "/imports/ebird-csv/status",
    { preValidation: requireAuth, schema: { response: replies(Type.Object(jobStatusFields(EbirdImportResult))) } },
    async (request) => ebirdImportJob(request.user!.id).status,
  );

  // Undo takes back the ids an import returned. Only rows still plain `seen` are cleared, so a
  // species photographed since stays collected and a target flag survives.
  app.post(
    "/imports/ebird-csv/undo",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          { speciesIds: Type.Array(Uuid(), { maxItems: MAX_UNDO_SPECIES }) },
          { additionalProperties: false },
        ),
        response: replies(Type.Object({ removed: Type.Integer() })),
      },
    },
    async (request) => {
      const userId = request.user!.id;
      const ids = request.body.speciesIds;
      const deleted = await pool.query(
        `DELETE FROM user_species
         WHERE user_id = $1 AND species_id = ANY($2::uuid[]) AND state = 'seen' AND NOT is_target`,
        [userId, ids],
      );
      const cleared = await pool.query(
        `UPDATE user_species SET state = NULL
         WHERE user_id = $1 AND species_id = ANY($2::uuid[]) AND state = 'seen'`,
        [userId, ids],
      );
      const removed = (deleted.rowCount ?? 0) + (cleared.rowCount ?? 0);
      // Kept on the job's result, so coming back to the page shows it undone.
      const last = ebirdImportJob(userId).status.result;
      if (last) last.undone = removed;
      return { removed };
    },
  );
}

async function runImport(
  userId: string,
  text: string,
  rows: Record<string, string>[],
  update: (patch: { phase: string }) => void,
): Promise<EbirdImportResult> {
  update({ phase: "species" });
  // One species can appear on many checklists: dedupe before hitting the DB.
  const scientificNames = [
    ...new Set(rows.map((r) => ebirdSpecies(r["Scientific Name"])).filter((n): n is string => n !== null)),
  ];

  // One statement: match every name, insert the new ones. Never downgrades collected -> seen
  // and never touches an already-seen row (ON CONFLICT DO NOTHING).
  const res = await pool.query<{ matched_names: string[]; added_ids: string[] }>(
    `WITH hit AS (
     SELECT DISTINCT ON (s.scientific_name) s.id, s.scientific_name
     FROM species s WHERE s.scientific_name = ANY($2::text[])
   ),
   ins AS (
     INSERT INTO user_species (user_id, species_id, state)
     SELECT $1, hit.id, 'seen' FROM hit
     ON CONFLICT (user_id, species_id) DO NOTHING
     RETURNING species_id
   )
   SELECT COALESCE((SELECT array_agg(scientific_name) FROM hit), '{}')::text[] AS matched_names,
          COALESCE((SELECT array_agg(species_id) FROM ins), '{}')::text[] AS added_ids`,
    [userId, scientificNames],
  );
  const matchedNames = new Set(res.rows[0]?.matched_names ?? []);
  const addedSpeciesIds = res.rows[0]?.added_ids ?? [];
  const unmatchedNames = scientificNames.filter((n) => !matchedNames.has(n));

  // The species are in by now, so a file without checklists (or a failed save) only loses those.
  update({ phase: "checklists" });
  let checklists: number | null = null;
  try {
    checklists = (await saveChecklists(userId, text)).checklists;
  } catch (err) {
    log.warn({ err }, "[ebird] Couldn't keep the checklists from an eBird import");
  }

  return {
    totalRows: rows.length,
    uniqueSpecies: scientificNames.length,
    matched: matchedNames.size,
    alreadySeenOrCollected: matchedNames.size - addedSpeciesIds.length,
    unmatched: unmatchedNames.length,
    unmatchedNames,
    addedSpeciesIds,
    checklists,
    undone: null,
  };
}
