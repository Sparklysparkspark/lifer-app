// "Match a folder I already have": a background read of the folder's names, then the user's
// confirmed choices saved. Nothing in the folder is ever moved or written; each part of an apply
// has its own Undo.
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { DEFAULT_FILING_RULES, MODES, MODE_FILING_PRESETS, NAME_MAX_LENGTH, type Mode } from "@lifer/shared";
import { pool, withTransaction } from "@lifer/core/db.js";
import { assertAllowedPath } from "@lifer/core/lib/allowedPaths.js";
import { requireAuth } from "../auth/session.js";
import { describeError } from "../lib/job.js";
import { userModes } from "../lib/modes.js";
import { Nullable, Ok, Uuid, notFoundOnInvalidId, replies, withSchemas } from "../lib/schema.js";
import { levelAllowed, parseFilingRule } from "../lib/userFileSettings.js";
import { SlowFolderError, proposeLayout, readFolderTree, ruleLevelsFor, type Proposal } from "./layoutMatch.js";
import { queueInPlace } from "./routes.js";
import { chooseFolders, unchooseFolders, unreadableReply, type ChosenFolder } from "./setAside.js";
import { appName } from "../lib/appBuild.js";

interface Match {
  id: string;
  userId: string;
  folder: string;
  running: boolean;
  error: string | null;
  proposal: Proposal | null;
  undo: { rule?: { mode: Mode; previous: unknown }; tripIds?: string[]; chosen?: ChosenFolder[] };
}

// Kept in memory: a proposal is only useful while its screen is open.
const matches = new Map<string, Match>();
const MAX_KEPT = 20;

const BranchKind = Type.Enum(["event", "trip", "date"]);
const Level = Type.Object({
  template: Type.String({ description: "The form most folders take, such as {words} {year}" }),
  pattern: Type.String({ description: "The pattern-language form; {words} until the kind fills it" }),
  fit: Type.Number(),
  total: Type.Number(),
  confidence: Type.Number(),
  misfits: Type.Array(Type.String(), { description: "Folders that don't fit, from the picked folder" }),
});
const ProposalSchema = Type.Object({
  found: Type.Boolean({ description: "False is the honest no-pattern answer" }),
  branches: Type.Array(
    Type.Object({
      category: Nullable(Type.String()),
      kind: BranchKind,
      levels: Type.Array(Level),
      ruleLevels: Type.Array(Type.String()),
      examples: Type.Array(Type.String()),
      named: Type.Array(
        Type.Object({
          path: Type.String(),
          name: Type.String(),
          kind: Type.Enum(["trip", "event"]),
          year: Nullable(Type.Number()),
        }),
      ),
    }),
  ),
  leftAlone: Type.Array(Type.String()),
  foldersPerLevel: Type.Array(Type.Number()),
  sampled: Type.Boolean(),
});
const MatchStatus = Type.Object({
  id: Uuid(),
  folder: Type.String(),
  running: Type.Boolean(),
  error: Nullable(Type.String()),
  proposal: Nullable(ProposalSchema),
});
const notFound = notFoundOnInvalidId("That folder match has expired. Pick the folder again.");

function startMatch(userId: string, folder: string): Match {
  const match: Match = { id: randomUUID(), userId, folder, running: true, error: null, proposal: null, undo: {} };
  matches.set(match.id, match);
  for (const id of matches.keys()) if (matches.size > MAX_KEPT) matches.delete(id);
  void readFolderTree(folder)
    .then(({ tree, sampled }) => proposeLayout(tree, sampled))
    .then((p) => {
      match.proposal = p;
    })
    .catch((err: NodeJS.ErrnoException) => {
      match.error =
        err instanceof SlowFolderError
          ? err.message
          : err.code === "ENOENT" || err.code === "ENOTDIR"
            ? "That folder isn't there. If it's on a drive, connect the drive and try again."
            : describeError(err);
    })
    .finally(() => {
      match.running = false;
    });
  return match;
}

const status = (m: Match) => ({ id: m.id, folder: m.folder, running: m.running, error: m.error, proposal: m.proposal });

export async function layoutMatchRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  const own = (id: string, userId: string) => {
    const m = matches.get(id);
    return m?.userId === userId ? m : null;
  };

  app.post(
    "/library/layout-match",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object({ path: Type.String({ minLength: 1, maxLength: 4096 }) }, { additionalProperties: false }),
        response: replies(MatchStatus, 202),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      if (!path.isAbsolute(request.body.path)) return reply.code(400).send({ error: "Pick a folder" });
      if ([...matches.values()].some((m) => m.userId === userId && m.running))
        return reply.code(409).send({ error: `${appName()} is still reading the last folder` });
      return reply.code(202).send(status(startMatch(userId, assertAllowedPath(request.body.path))));
    },
  );

  app.get(
    "/library/layout-match/:id",
    {
      preValidation: requireAuth,
      config: notFound,
      schema: { params: Type.Object({ id: Uuid() }), response: replies(MatchStatus) },
    },
    async (request, reply) => {
      const m = own(request.params.id, request.user!.id);
      if (!m) return reply.code(404).send({ error: "That folder match has expired. Pick the folder again." });
      return status(m);
    },
  );

  app.post(
    "/library/layout-match/:id/apply",
    {
      preValidation: requireAuth,
      config: notFound,
      schema: {
        params: Type.Object({ id: Uuid() }),
        body: Type.Object(
          {
            mode: Type.Optional(Type.Enum([...MODES], { description: "General if left out" })),
            branches: Type.Array(
              Type.Object(
                {
                  category: Nullable(Type.String({ maxLength: 1024 })),
                  kind: Type.Enum(["event", "trip", "date", "leave"]),
                },
                { additionalProperties: false },
              ),
              { maxItems: 500, description: "The user's kind per branch; a branch left out keeps Lifer's" },
            ),
            makeTrips: Type.Optional(Type.Boolean({ description: "Make the branches' folders trips and events" })),
            importInPlace: Type.Optional(Type.Boolean({ description: "Add the folder's photos where they are" })),
          },
          { additionalProperties: false },
        ),
        response: replies(
          Type.Object({ tripsCreated: Type.Number(), tripsSkipped: Type.Number(), importQueued: Type.Boolean() }),
        ),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const m = own(request.params.id, userId);
      if (!m) return reply.code(404).send({ error: "That folder match has expired. Pick the folder again." });
      if (!m.proposal?.found) return reply.code(409).send({ error: "There's no pattern to use yet" });
      const mode = request.body.mode ?? "general";
      if (mode === "wildlife" || !(await userModes(userId)).includes(mode))
        return reply.code(400).send({ error: "That mode is off" });

      const chosen = m.proposal.branches.flatMap((b) => {
        const kind = request.body.branches.find((c) => c.category === b.category)?.kind ?? b.kind;
        return kind === "leave" ? [] : [{ ...b, kind }];
      });
      const whens = chosen.map((b) => (b.kind === "date" ? "other" : b.kind));
      if (chosen.length === 0) return reply.code(400).send({ error: "Keep at least one folder" });
      if (new Set(whens).size < whens.length)
        return reply.code(400).send({ error: "Pick one folder for events, one for trips and one for the rest" });
      const branches = chosen.map((b, i) => ({ when: whens[i], levels: ruleLevelsFor(b, b.kind) }));
      const layout =
        branches.find((b) => b.when === "other")?.levels ?? MODE_FILING_PRESETS.general![0].rules.edit.layout;
      const rule = { ...DEFAULT_FILING_RULES.edit, layout, branches, subfolder: false, folder: m.folder };
      if (![...layout, ...branches.flatMap((b) => b.levels)].every((l) => levelAllowed(l, mode)))
        return reply.code(400).send({ error: `A folder name there is too long for ${appName()} to file into` });

      // The import is checked first: a drive that's gone leaves nothing half done.
      let picked: ChosenFolder[] | undefined;
      if (request.body.importInPlace) {
        const result = await chooseFolders(userId, [m.folder]);
        if (result.unreadable) return reply.code(409).send(unreadableReply(result.unreadable));
        picked = result.chosen;
      }

      const previous = (
        await pool.query<{ rules: unknown }>(`SELECT mode_filing_rules -> $2 AS rules FROM users WHERE id = $1`, [
          userId,
          mode,
        ])
      ).rows[0]?.rules;
      await pool.query(
        `UPDATE users SET mode_filing_rules = jsonb_set(mode_filing_rules, ARRAY[$3], $1::jsonb) WHERE id = $2`,
        [JSON.stringify({ edit: parseFilingRule(rule, mode) }), userId, mode],
      );
      m.undo.rule = { mode, previous: previous ?? null };

      let tripsCreated = 0;
      let tripsSkipped = 0;
      if (request.body.makeTrips) {
        const named = chosen.flatMap((b) => (b.kind === "date" ? [] : b.named.map((n) => ({ ...n, kind: b.kind }))));
        const ids = await withTransaction(async (client) => {
          const taken = new Set(
            (
              await client.query<{ f: string }>(
                `SELECT source_folder AS f FROM trips WHERE user_id = $1
                 UNION SELECT destination_folder FROM trips WHERE user_id = $1 AND destination_folder IS NOT NULL`,
                [userId],
              )
            ).rows.map((r) => r.f),
          );
          const fresh = named
            .map((n) => ({ ...n, folder: path.join(m.folder, ...n.path.split("/")) }))
            .filter((n) => !taken.has(n.folder));
          tripsSkipped = named.length - fresh.length;
          if (fresh.length === 0) return [];
          // Dates from the year, until the photos refine them.
          const res = await client.query<{ id: string }>(
            `INSERT INTO trips (user_id, name, source_folder, destination_folder, kind, start_date, end_date, external_folder)
             SELECT $1, n, f, f, k, make_date(y, 1, 1), make_date(y, 12, 31), true
               FROM unnest($2::text[], $3::text[], $4::text[], $5::int[]) AS t(n, f, k, y)
             RETURNING id`,
            [
              userId,
              fresh.map((n) => Array.from(n.name.trim()).slice(0, NAME_MAX_LENGTH).join("")),
              fresh.map((n) => n.folder),
              fresh.map((n) => n.kind),
              fresh.map((n) => n.year),
            ],
          );
          return res.rows.map((r) => r.id);
        });
        tripsCreated = ids.length;
        m.undo.tripIds = ids;
      }

      if (picked) {
        await queueInPlace(userId, [m.folder]);
        m.undo.chosen = picked;
      }
      return { tripsCreated, tripsSkipped, importQueued: !!picked };
    },
  );

  // Each part of an apply undoes on its own.
  app.post(
    "/library/layout-match/:id/undo",
    {
      preValidation: requireAuth,
      config: notFound,
      schema: {
        params: Type.Object({ id: Uuid() }),
        body: Type.Object({ part: Type.Enum(["rule", "trips", "import"]) }, { additionalProperties: false }),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const m = own(request.params.id, userId);
      if (!m) return reply.code(404).send({ error: "That folder match has expired. Pick the folder again." });
      const { part } = request.body;
      if (part === "rule" && m.undo.rule) {
        const { mode, previous } = m.undo.rule;
        await pool.query(
          previous === null
            ? `UPDATE users SET mode_filing_rules = mode_filing_rules - $2 WHERE id = $1`
            : `UPDATE users SET mode_filing_rules = jsonb_set(mode_filing_rules, ARRAY[$2], $3::jsonb) WHERE id = $1`,
          previous === null ? [userId, mode] : [userId, mode, JSON.stringify(previous)],
        );
        delete m.undo.rule;
      } else if (part === "trips" && m.undo.tripIds) {
        // Their photos stay; only the trips go (ON DELETE SET NULL).
        await pool.query(`DELETE FROM trips WHERE user_id = $1 AND id = ANY($2::uuid[])`, [userId, m.undo.tripIds]);
        delete m.undo.tripIds;
      } else if (part === "import" && m.undo.chosen) {
        // Stops a queued import; photos an import already added stay.
        await pool.query(`DELETE FROM in_place_imports WHERE user_id = $1 AND folder = $2`, [userId, m.folder]);
        await unchooseFolders(userId, m.undo.chosen);
        delete m.undo.chosen;
      } else return reply.code(409).send({ error: "Nothing to undo" });
      return { ok: true };
    },
  );
}
