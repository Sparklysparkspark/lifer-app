// Teams, players and rosters (SPT2-02), and tagging them onto photos. Every route is 404 unless the
// account has Sports on. Writes run in one transaction; photo files follow in the background.
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { pool, withTransaction } from "@lifer/core/db.js";
import { SPORTS, facetValueProblem } from "@lifer/shared";
import { requireAuth, requireScope } from "../auth/session.js";
import { userModes } from "../lib/modes.js";
import { contentDisposition } from "../lib/httpFile.js";
import { IdParams, Nullable, Ok, Uuid, notFoundOnInvalidId, replies, withSchemas } from "../lib/schema.js";
import { syncFilesInBackground } from "../captures/tags.js";
import { MAX_ROSTER_BYTES, formatRoster, parseRoster, type RosterFormat } from "./rosterFiles.js";
import {
  NameTaken,
  applyToPhotos,
  createTeam,
  deletePlayer,
  deleteTeam,
  importRoster,
  listPlayers,
  listTeams,
  ownsTeam,
  playerDetail,
  putRosterLine,
  renamePlayer,
  restore,
  rosterClashes,
  rosterOf,
  suggestPlayerName,
  unapply,
  updateTeam,
} from "./teams.js";

const MAX_PHOTOS = 5000;
export const Sport = Type.Union(
  SPORTS.map((s) => Type.Literal(s.id)),
  { description: "A sport id from the shared list" },
);
const Name = Type.String({ minLength: 1, maxLength: 400, description: "Trimmed, 1 to 200 characters, no |" });
const Team = Type.Object({ id: Uuid(), sport: Type.String(), name: Type.String(), shortName: Nullable(Type.String()) });
const Player = Type.Object({ id: Uuid(), name: Type.String() });
const RosterLine = Type.Object({
  id: Uuid(),
  teamId: Uuid(),
  playerId: Uuid(),
  name: Type.String(),
  seasonId: Nullable(Uuid()),
  number: Nullable(Type.String()),
  position: Nullable(Type.String()),
});
const Format = Type.Union([Type.Literal("lines"), Type.Literal("photomechanic"), Type.Literal("csv")]);
const RosterFile = Type.Object(
  {
    format: Format,
    text: Type.String({ maxLength: MAX_ROSTER_BYTES }),
    seasonId: Type.Optional(Nullable(Uuid())),
    team: Type.Optional(Type.String({ maxLength: 500, description: "Which team's lines, for a file naming several" })),
  },
  { additionalProperties: false },
);
const Removed = Type.Object(
  {
    name: Name,
    sport: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
    shortName: Type.Optional(Nullable(Type.String({ maxLength: 500 }))),
    roster: Type.Array(
      Type.Object({
        teamId: Uuid(),
        playerId: Uuid(),
        seasonId: Nullable(Uuid()),
        number: Nullable(Type.String({ minLength: 1, maxLength: 500 })),
        position: Nullable(Type.String({ minLength: 1, maxLength: 500 })),
      }),
      { maxItems: 10000 },
    ),
    captureIds: Type.Array(Uuid(), { maxItems: 1_000_000 }),
  },
  { description: "What the delete took away; send it back to undo" },
);
const Applied = Type.Array(
  Type.Object({
    captureId: Uuid(),
    tags: Type.Array(Type.String({ pattern: "^(Team|Player|Number)\\|" }), { maxItems: 10 }),
  }),
  { maxItems: MAX_PHOTOS, description: "The tags the apply added, per photo; send them back to undo" },
);
const Changed = Type.Object({ updated: Type.Integer({ description: "Photos whose tags changed" }) });
const TeamParams = Type.Object({ id: Uuid() });
const notFound = { error: "Not found" };

/** Trimmed name, or the reason it can't be a tag. */
function cleanName(raw: string): { name: string } | { error: string } {
  const name = raw.trim();
  const problem = facetValueProblem(name);
  return problem ? { error: `A name ${problem.replace(/^a value /, "")}` } : { name };
}

export async function sportsTeamRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  fastify.addHook("preHandler", async (request, reply) => {
    if (request.user && !(await userModes(request.user.id)).includes("sports")) return reply.code(404).send(notFound);
  });
  const write = { preValidation: requireScope("photos.write") };
  const taken = { error: "That name is already used", code: "name_taken" };
  // One name is one Player| tag, so a second player of that name gets a distinct one to offer.
  const playerTaken = async (userId: string, name: string, at: Parameters<typeof suggestPlayerName>[3]) => ({
    ...taken,
    suggestion: await suggestPlayerName(pool, userId, name, at),
  });

  app.get(
    "/sports/teams",
    { preValidation: requireAuth, schema: { response: replies(Type.Object({ teams: Type.Array(Team) })) } },
    async (request) => ({ teams: await listTeams(pool, request.user!.id) }),
  );

  app.post(
    "/sports/teams",
    {
      ...write,
      schema: {
        body: Type.Object(
          { sport: Sport, name: Name, shortName: Type.Optional(Nullable(Type.String({ maxLength: 500 }))) },
          { additionalProperties: false },
        ),
        response: replies(Team),
      },
    },
    async (request, reply) => {
      const n = cleanName(request.body.name);
      if ("error" in n) return reply.code(400).send(n);
      try {
        return await withTransaction((db) =>
          createTeam(db, request.user!.id, {
            ...request.body,
            name: n.name,
            shortName: request.body.shortName?.trim() || null,
          }),
        );
      } catch (err) {
        if (err instanceof NameTaken) return reply.code(409).send(taken);
        throw err;
      }
    },
  );

  // A new name renames the Team| tag on every photo with it.
  app.patch(
    "/sports/teams/:id",
    {
      ...write,
      config: notFoundOnInvalidId("Team not found"),
      schema: {
        params: IdParams,
        body: Type.Object(
          {
            sport: Type.Optional(Sport),
            name: Type.Optional(Name),
            shortName: Type.Optional(Nullable(Type.String({ maxLength: 500 }))),
          },
          { additionalProperties: false },
        ),
        response: replies(Type.Object({ team: Team, updated: Type.Integer() })),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { name: rawName, shortName, sport } = request.body;
      const n = rawName === undefined ? undefined : cleanName(rawName);
      if (n && "error" in n) return reply.code(400).send(n);
      try {
        const out = await withTransaction((db) =>
          updateTeam(db, userId, request.params.id, {
            sport,
            name: n?.name,
            shortName: shortName === undefined ? undefined : shortName?.trim() || null,
          }),
        );
        if (!out) return reply.code(404).send({ error: "Team not found" });
        syncFilesInBackground(userId, out.captureIds, request.log);
        return { team: out.team, updated: out.captureIds.length };
      } catch (err) {
        if (err instanceof NameTaken) return reply.code(409).send(taken);
        throw err;
      }
    },
  );

  // Takes the Team| tag off its photos too; players and their tags stay.
  app.delete(
    "/sports/teams/:id",
    {
      ...write,
      config: notFoundOnInvalidId("Team not found"),
      schema: { params: IdParams, response: replies(Type.Object({ removed: Removed })) },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const removed = await withTransaction((db) => deleteTeam(db, userId, request.params.id));
      if (!removed) return reply.code(404).send({ error: "Team not found" });
      syncFilesInBackground(userId, removed.captureIds, request.log);
      return { removed };
    },
  );

  // Every player, including one only a Player| tag names so far (from a file or an app).
  app.get(
    "/sports/players",
    { preValidation: requireAuth, schema: { response: replies(Type.Object({ players: Type.Array(Player) })) } },
    async (request) => ({ players: await withTransaction((db) => listPlayers(db, request.user!.id)) }),
  );

  // A player's teams and numbers over time, and the events their photos are in, for the Player page.
  app.get(
    "/sports/players/:id",
    {
      preValidation: requireAuth,
      config: notFoundOnInvalidId("Player not found"),
      schema: {
        params: IdParams,
        response: replies(
          Type.Object({
            player: Player,
            photoCount: Type.Integer({ description: "Photos with the player's tag, in an event or not" }),
            places: Type.Array(
              Type.Object({
                teamId: Uuid(),
                team: Type.String(),
                seasonId: Nullable(Uuid()),
                season: Nullable(Type.String()),
                number: Nullable(Type.String()),
                position: Nullable(Type.String()),
              }),
            ),
            events: Type.Array(Type.Object({ tripId: Uuid(), seasonId: Nullable(Uuid()), photoCount: Type.Integer() })),
          }),
        ),
      },
    },
    async (request, reply) =>
      (await playerDetail(pool, request.user!.id, request.params.id)) ??
      reply.code(404).send({ error: "Player not found" }),
  );

  app.patch(
    "/sports/players/:id",
    {
      ...write,
      config: notFoundOnInvalidId("Player not found"),
      schema: {
        params: IdParams,
        body: Type.Object({ name: Name }, { additionalProperties: false }),
        response: replies(Type.Object({ player: Player, updated: Type.Integer() })),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const n = cleanName(request.body.name);
      if ("error" in n) return reply.code(400).send(n);
      try {
        const out = await withTransaction((db) => renamePlayer(db, userId, request.params.id, n.name));
        if (!out) return reply.code(404).send({ error: "Player not found" });
        syncFilesInBackground(userId, out.captureIds, request.log);
        return { player: out.player, updated: out.captureIds.length };
      } catch (err) {
        if (err instanceof NameTaken) return reply.code(409).send(await playerTaken(userId, n.name, request.params.id));
        throw err;
      }
    },
  );

  app.delete(
    "/sports/players/:id",
    {
      ...write,
      config: notFoundOnInvalidId("Player not found"),
      schema: { params: IdParams, response: replies(Type.Object({ removed: Removed })) },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const removed = await withTransaction((db) => deletePlayer(db, userId, request.params.id));
      if (!removed) return reply.code(404).send({ error: "Player not found" });
      syncFilesInBackground(userId, removed.captureIds, request.log);
      return { removed };
    },
  );

  // Undo of a team or player delete. The answer's id is new.
  app.post(
    "/sports/restore",
    {
      ...write,
      schema: {
        body: Type.Object(
          { kind: Type.Union([Type.Literal("team"), Type.Literal("player")]), removed: Removed },
          { additionalProperties: false },
        ),
        response: replies(Type.Object({ id: Uuid(), updated: Type.Integer() })),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { kind, removed } = request.body;
      const n = cleanName(removed.name);
      if ("error" in n) return reply.code(400).send(n);
      try {
        const out = await withTransaction((db) => restore(db, userId, kind, { ...removed, name: n.name }));
        syncFilesInBackground(userId, out.captureIds, request.log);
        return { id: out.id, updated: out.captureIds.length };
      } catch (err) {
        const place = removed.roster[0];
        if (err instanceof NameTaken && kind === "player")
          return reply.code(409).send(await playerTaken(userId, n.name, place));
        if (err instanceof NameTaken) return reply.code(409).send(taken);
        throw err;
      }
    },
  );

  const SeasonQuery = Type.Object({ seasonId: Type.Optional(Uuid()) });

  app.get(
    "/sports/teams/:id/roster",
    {
      preValidation: requireAuth,
      config: notFoundOnInvalidId("Team not found"),
      schema: {
        params: TeamParams,
        querystring: SeasonQuery,
        response: replies(Type.Object({ roster: Type.Array(RosterLine) })),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      if (!(await ownsTeam(pool, userId, request.params.id))) return reply.code(404).send({ error: "Team not found" });
      return { roster: await rosterOf(pool, userId, request.params.id, request.query.seasonId) };
    },
  );

  // Adds a player to the roster (found or created by name), or updates their number and position.
  app.post(
    "/sports/teams/:id/roster",
    {
      ...write,
      config: notFoundOnInvalidId("Team not found"),
      schema: {
        params: TeamParams,
        body: Type.Object(
          {
            name: Name,
            number: Type.Optional(Nullable(Type.String({ pattern: "^[0-9A-Za-z-]{1,8}$" }))),
            position: Type.Optional(Nullable(Type.String({ maxLength: 500 }))),
            seasonId: Type.Optional(Nullable(Uuid())),
            samePlayer: Type.Optional(
              Type.Boolean({ description: "Use the player of this name even when they're only on other teams" }),
            ),
          },
          { additionalProperties: false },
        ),
        response: replies(RosterLine),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { seasonId, number, position, samePlayer } = request.body;
      const n = cleanName(request.body.name);
      if ("error" in n) return reply.code(400).send(n);
      const line = await withTransaction(async (db) => {
        if (!(await ownsTeam(db, userId, request.params.id, seasonId))) return null;
        // Same rule as an import: a name only another team's player has may be someone else.
        const clash = samePlayer
          ? undefined
          : (
              await rosterClashes(db, userId, request.params.id, seasonId ?? null, [
                { line: 1, name: n.name, number: number ?? "", team: "", season: "" },
              ])
            ).find((c) => c.code === "name_taken");
        if (clash) return { clash };
        return putRosterLine(db, userId, request.params.id, {
          name: n.name,
          number,
          position: position?.trim() || null,
          seasonId,
        });
      });
      if (line && "clash" in line) {
        const clash = { ...taken, suggestion: line.clash.suggestion ?? null };
        return reply.code(409).send(clash);
      }
      return line ?? reply.code(404).send({ error: "Team not found" });
    },
  );

  // Takes a player off a roster; the player and their tags stay.
  app.delete(
    "/sports/roster/:id",
    { ...write, config: notFoundOnInvalidId("Not found"), schema: { params: IdParams, response: replies(Ok) } },
    async (request, reply) => {
      const res = await pool.query(`DELETE FROM roster WHERE id = $1 AND user_id = $2`, [
        request.params.id,
        request.user!.id,
      ]);
      return res.rowCount ? { ok: true } : reply.code(404).send(notFound);
    },
  );

  // What a roster file holds, with its problems by line, before anything is saved.
  app.post(
    "/sports/teams/:id/roster/preview",
    {
      ...write,
      config: notFoundOnInvalidId("Team not found"),
      schema: {
        params: TeamParams,
        body: RosterFile,
        response: replies(
          Type.Object({
            rows: Type.Array(
              Type.Object({
                number: Type.String(),
                name: Type.String(),
                team: Type.String(),
                season: Type.String(),
                line: Type.Optional(Type.Integer()),
              }),
            ),
            problems: Type.Array(
              Type.Object({
                line: Type.Integer(),
                code: Type.String({
                  description:
                    "name_taken: only another team's player has this name (one name is one Player tag); number_taken: another player wears it here",
                }),
                suggestion: Type.Optional(
                  Nullable(Type.String({ description: "With name_taken: a distinct name to offer for editing" })),
                ),
              }),
            ),
            teams: Type.Array(Type.String(), { description: "More than one: ask which team the file means" }),
          }),
        ),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      if (!(await ownsTeam(pool, userId, request.params.id))) return reply.code(404).send({ error: "Team not found" });
      const { text, format, team, seasonId } = request.body;
      const parsed = parseRoster(text, format);
      // The lines an import of this file would save.
      const saving = parsed.rows.filter((r) => parsed.teams.length <= 1 || !r.team || r.team === team);
      const clashes = await rosterClashes(pool, userId, request.params.id, seasonId ?? null, saving);
      return { ...parsed, problems: [...parsed.problems, ...clashes].sort((a, b) => a.line - b.line) };
    },
  );

  // Saves a previewed file's good lines; places already on the roster and not in the file stay.
  app.post(
    "/sports/teams/:id/roster/import",
    {
      ...write,
      config: notFoundOnInvalidId("Team not found"),
      schema: {
        params: TeamParams,
        body: RosterFile,
        response: replies(Type.Object({ saved: Type.Integer({ description: "Roster places added or changed" }) })),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { seasonId, text, format, team } = request.body;
      const out = await withTransaction(async (db) =>
        (await ownsTeam(db, userId, request.params.id, seasonId))
          ? importRoster(db, userId, request.params.id, seasonId ?? null, text, format, team)
          : null,
      );
      if (!out) return reply.code(404).send({ error: "Team not found" });
      if ("error" in out)
        return reply
          .code(400)
          .send(
            out.error === "team"
              ? { error: "The file names more than one team; pick one from the preview", code: "pick_team" }
              : { error: "That file can't be read as a roster", code: "bad_file" },
          );
      return out;
    },
  );

  // The roster of one season (none: places with no season) as a file to download.
  app.get(
    "/sports/teams/:id/roster/export",
    {
      preValidation: requireAuth,
      config: notFoundOnInvalidId("Team not found"),
      schema: {
        params: TeamParams,
        querystring: Type.Object({ format: Format, seasonId: Type.Optional(Uuid()) }),
        response: replies(Type.String({ description: "The roster file" })),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { format, seasonId } = request.query;
      const names = await pool.query<{ team: string; season: string | null }>(
        `SELECT t.name AS team, (SELECT s.name FROM seasons s WHERE s.id = $3 AND s.user_id = $2) AS season
           FROM teams t WHERE t.id = $1 AND t.user_id = $2`,
        [request.params.id, userId, seasonId ?? null],
      );
      const head = names.rows[0];
      if (!head || (seasonId && head.season === null)) return reply.code(404).send({ error: "Team not found" });
      const lines = await rosterOf(pool, userId, request.params.id, seasonId ?? null);
      // A place with no number can't be written: every format keys on the number.
      const rows = lines
        .filter((l) => l.number)
        .map((l) => ({ number: l.number!, name: l.name, team: head.team, season: head.season ?? "" }));
      const ext = format === "csv" ? "csv" : "txt";
      reply.header("Content-Type", `${format === "csv" ? "text/csv" : "text/plain"}; charset=utf-8`);
      reply.header("Content-Disposition", contentDisposition(`${head.team}.${ext}`));
      // The route's JSON response schema doesn't apply to a string body sent raw.
      return reply.send(formatRoster(rows, format as RosterFormat) as never);
    },
  );

  // Tags a team and/or player onto photos (see applyToPhotos). The answer is what Undo sends back.
  app.post(
    "/sports/apply",
    {
      ...write,
      schema: {
        body: Type.Object(
          {
            captureIds: Type.Array(Uuid(), { minItems: 1, maxItems: MAX_PHOTOS }),
            teamId: Type.Optional(Uuid()),
            playerId: Type.Optional(Uuid()),
            seasonId: Type.Optional(Uuid()),
          },
          { additionalProperties: false },
        ),
        response: replies(Type.Object({ applied: Applied })),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { teamId, playerId } = request.body;
      if (!teamId && !playerId) return reply.code(400).send({ error: "Pick a team or a player" });
      const applied = await withTransaction((db) => applyToPhotos(db, userId, request.body));
      if (!applied) return reply.code(404).send(notFound);
      syncFilesInBackground(
        userId,
        applied.map((a) => a.captureId),
        request.log,
      );
      return { applied };
    },
  );

  app.post(
    "/sports/apply/undo",
    {
      ...write,
      schema: {
        body: Type.Object({ applied: Applied }, { additionalProperties: false }),
        response: replies(Changed),
      },
    },
    async (request) => {
      const userId = request.user!.id;
      const ids = await withTransaction((db) => unapply(db, userId, request.body.applied));
      syncFilesInBackground(userId, ids, request.log);
      return { updated: ids.length };
    },
  );
}
