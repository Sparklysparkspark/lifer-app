// Settings > Import > Lightroom Classic catalogue: read it into a preview, then apply the chosen
// kinds in the background. Desktop only: the catalogue is a file on the user's own computer.
import { existsSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { pool } from "@lifer/core/db.js";
import { assertAllowedPath } from "@lifer/core/lib/allowedPaths.js";
import { log } from "@lifer/core/lib/log.js";
import { requireAuth } from "../../auth/session.js";
import { desktopOnly } from "../../settings/requireDesktopMode.js";
import { createJob } from "../../lib/job.js";
import { Nullable, Ok, Open, Uuid, replies, withSchemas } from "../../lib/schema.js";
import { applyChangeSet, undoImport, undoSummary, type ApplyResult } from "./apply.js";
import { actOnInBoth, checkCopies, IN_BOTH_ACTIONS, undoInBoth, type InBothResult } from "./inBoth.js";
import { getInstallSetting, setInstallSetting } from "../../lib/installSettings.js";
import { readCatalog, readCatalogTree } from "./catalog.js";
import { buildPreview, GROUPS, type Group, type Preview } from "./plan.js";
import type { ChangeSet, Scope } from "./types.js";

type Read = { path: string; preview: Preview };

const readJob = createJob<Read, { processed: number | null }>("lightroom-read", { processed: null });
const applyJob = createJob<ApplyResult, { processed: number | null }>("lightroom-apply", { processed: null });
const inBothJob = createJob<InBothResult, { processed: number | null }>("lightroom-in-both", { processed: null });

// The last catalogue read, kept so Apply doesn't read it twice; dropped once applied.
let cached: { path: string; userId: string; changes: ChangeSet } | null = null;

const PathBody = Type.Object({ path: Type.String({ minLength: 1 }) }, { additionalProperties: false });
const Job = Open({});
const ScopeSchema = Type.Object(
  {
    folders: Type.Array(Type.String({ minLength: 1, maxLength: 4096 }), { maxItems: 10_000 }),
    subfolders: Type.Boolean(),
    collections: Type.Array(Type.Integer(), { maxItems: 10_000 }),
  },
  { additionalProperties: false, description: "Nothing chosen means the whole catalogue" },
);
const Tree = Type.Object({
  folders: Type.Array(
    Type.Object({
      path: Type.String(),
      parent: Nullable(Type.String()),
      name: Type.String(),
      count: Type.Integer(),
      total: Type.Integer(),
    }),
  ),
  collections: Type.Array(
    Type.Object({
      id: Type.Integer(),
      parent: Nullable(Type.Integer()),
      name: Type.String(),
      set: Type.Boolean(),
      count: Type.Integer(),
    }),
  ),
  smartCollections: Type.Integer(),
  scope: Nullable(ScopeSchema),
});

// Remembered per catalogue, so a re-import covers the same photos.
const scopeKey = (userId: string, file: string) => `lightroom_scope:${userId}:${file.toLowerCase()}`;
const savedScope = (userId: string, file: string) => getInstallSetting<Scope>(pool, scopeKey(userId, file));

function catalogPath(raw: string): string | null {
  const file = assertAllowedPath(raw);
  return file.toLowerCase().endsWith(".lrcat") && existsSync(file) ? file : null;
}

export async function lightroomRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  const guard = { preValidation: [requireAuth, desktopOnly] };

  app.post(
    "/lightroom/tree",
    { ...guard, schema: { body: PathBody, response: replies(Tree) } },
    async (request, reply) => {
      const file = catalogPath(request.body.path);
      if (!file) return reply.code(400).send({ error: "Choose a Lightroom Classic catalogue (a .lrcat file)" });
      return { ...(await readCatalogTree(file)), scope: await savedScope(request.user!.id, file) };
    },
  );

  app.post(
    "/lightroom/preview",
    {
      ...guard,
      schema: {
        body: Type.Object(
          { path: Type.String({ minLength: 1 }), scope: Type.Optional(ScopeSchema) },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const file = catalogPath(request.body.path);
      if (!file) return reply.code(400).send({ error: "Choose a Lightroom Classic catalogue (a .lrcat file)" });
      const userId = request.user!.id;
      if (readJob.status.running) return reply.code(409).send({ error: "A catalogue is already being read" });
      if (request.body.scope) await setInstallSetting(pool, scopeKey(userId, file), request.body.scope);
      const scope = request.body.scope ?? (await savedScope(userId, file));
      const started = readJob.start(async (ctx) => {
        ctx.update({ phase: "reading" });
        const changes = await readCatalog(file, userId, scope);
        await checkCopies(ctx, userId, changes);
        cached = { path: file, userId, changes };
        // The path as chosen, which the page matches on: `file` is resolved (macOS's /var is /private/var).
        return { path: request.body.path, preview: buildPreview(changes) };
      });
      if (!started) return reply.code(409).send({ error: "A catalogue is already being read" });
      return { ok: true };
    },
  );

  app.get("/lightroom/preview", { ...guard, schema: { response: replies(Job) } }, async () => readJob.status);

  app.post(
    "/lightroom/apply",
    {
      ...guard,
      schema: {
        body: Type.Object(
          {
            path: Type.String({ minLength: 1 }),
            groups: Type.Array(Type.Union(GROUPS.map((g) => Type.Literal(g)))),
            lightroomWins: Type.Boolean(),
          },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const file = catalogPath(request.body.path);
      if (!file) return reply.code(400).send({ error: "Choose a Lightroom Classic catalogue (a .lrcat file)" });
      const userId = request.user!.id;
      if (inBothJob.status.running) return reply.code(409).send({ error: "Wait for the fix to finish" });
      const groups = new Set<Group>(request.body.groups);
      const started = applyJob.start(async (ctx) => {
        const changes =
          cached && cached.path === file && cached.userId === userId
            ? cached.changes
            : await readCatalog(file, userId, await savedScope(userId, file));
        cached = null;
        return applyChangeSet(ctx, userId, changes, groups, request.body.lightroomWins);
      });
      if (!started) return reply.code(409).send({ error: "An import is already running" });
      return { ok: true };
    },
  );

  app.get("/lightroom/apply", { ...guard, schema: { response: replies(Job) } }, async () => applyJob.status);

  app.post(
    "/lightroom/in-both",
    {
      ...guard,
      schema: {
        description: "Fixes photos in both Lifer and the catalogue; runs in the background",
        body: Type.Object(
          {
            path: Type.String({ minLength: 1 }),
            action: Type.Union(IN_BOTH_ACTIONS.map((a) => Type.Literal(a))),
            captureIds: Type.Optional(
              Type.Array(Uuid(), { maxItems: 100_000, description: "Only these photos; all it is for when left out" }),
            ),
          },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const file = catalogPath(request.body.path);
      if (!file) return reply.code(400).send({ error: "Choose a Lightroom Classic catalogue (a .lrcat file)" });
      const userId = request.user!.id;
      if (readJob.status.running || applyJob.status.running)
        return reply.code(409).send({ error: "Wait for the catalogue to finish" });
      const { action, captureIds } = request.body;
      const started = inBothJob.start(async (ctx) => {
        let changes = cached && cached.path === file && cached.userId === userId ? cached.changes : null;
        if (!changes) {
          ctx.update({ phase: "reading" });
          changes = await readCatalog(file, userId, await savedScope(userId, file));
          await checkCopies(ctx, userId, changes);
        }
        // Which photos match what changes with the fix, so the next read starts afresh.
        cached = null;
        ctx.update({ phase: "fixing", processed: null });
        return actOnInBoth(userId, changes, action, captureIds);
      });
      if (!started) return reply.code(409).send({ error: "Another fix is still running" });
      return { ok: true };
    },
  );

  app.get("/lightroom/in-both", { ...guard, schema: { response: replies(Job) } }, async () => inBothJob.status);

  app.post(
    "/lightroom/in-both/undo",
    {
      ...guard,
      schema: { body: Type.Object({ batchId: Uuid() }, { additionalProperties: false }), response: replies(Ok) },
    },
    async (request, reply) => {
      if (inBothJob.status.running) return reply.code(409).send({ error: "Wait for the fix to finish" });
      if (!(await undoInBoth(request.user!.id, request.body.batchId)))
        return reply.code(404).send({ error: "Nothing to undo" });
      cached = null;
      return { ok: true };
    },
  );

  app.get(
    "/lightroom/undo",
    {
      ...guard,
      schema: {
        response: replies(
          Type.Object({
            last: Nullable(Type.Object({ createdAt: Type.String(), photos: Type.Integer(), albums: Type.Integer() })),
          }),
        ),
      },
    },
    async (request) => ({ last: await undoSummary(request.user!.id) }),
  );

  app.post("/lightroom/undo", { ...guard, schema: { response: replies(Ok) } }, async (request, reply) => {
    if (applyJob.status.running) return reply.code(409).send({ error: "Wait for the import to finish" });
    if (!(await undoImport(request.user!.id))) return reply.code(404).send({ error: "Nothing to undo" });
    log.info("Undid the last Lightroom import");
    return { ok: true };
  });
}
