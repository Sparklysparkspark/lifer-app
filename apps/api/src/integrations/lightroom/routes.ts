// Settings > Import > Lightroom Classic catalogue: read it into a preview, then apply the chosen
// kinds in the background. Desktop only: the catalogue is a file on the user's own computer.
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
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
import { inPlacePending, queueInPlace } from "../../library/routes.js";
import { chooseFolder, ignoreFolders, setAsideCount, waitingFolders } from "../../library/setAside.js";
import { catalogFolder, fitMovedFolder, pathKey, readCatalog, readCatalogTree, saveMovedFolder } from "./catalog.js";
import { installPlugin, PluginFolderError, pluginState } from "./plugin.js";
import { buildPreview, GROUPS, type Group, type Preview } from "./plan.js";
import type { ChangeSet, Scope } from "./types.js";

type Read = { path: string; preview: Preview & { offlineFolders: string[] } };

const readJob = createJob<Read, { processed: number | null }>("lightroom-read", { processed: null });
const applyJob = createJob<ApplyResult, { processed: number | null }>("lightroom-apply", { processed: null });
const inBothJob = createJob<InBothResult, { processed: number | null }>("lightroom-in-both", { processed: null });

// The last catalogue read, reused by the in-both fix; dropped once anything is applied.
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
// The catalogue last opened, so Review and Settings can change its folders without choosing it again.
const catalogKey = (userId: string) => `lightroom_catalog:${userId}`;

/** Brings Review in line with a scope change: folders it now leaves out are ignored with their
 *  waiting photos, and folders an earlier choice left out that this one covers are ignored no
 *  longer, so widening it later imports them. Folders ignored by hand stay ignored, unless they hold
 *  a newly chosen folder: choosing wins, as in a folder import (chooseFolder). Answers both, with
 *  their photo counts, for Undo and the toast. Only a folders-only scope leaves whole folders out;
 *  one with collections can still pick photos from any folder. */
async function applyScopeToReview(
  userId: string,
  file: string,
  old: Scope | null,
  scope: Scope,
): Promise<{ leftOut: string[]; back: string[]; leftOutPhotos: number; backPhotos: number }> {
  const slashed = (p: string) => pathKey(p).replace(/\/?$/, "/");
  const covers = (s: Scope | null) => {
    const whole = !s || s.folders.length === 0 || s.collections.length > 0;
    const chosen = whole ? [] : s.folders.map(slashed);
    // A parent of a chosen folder isn't in scope itself, but ignoring it would ignore the chosen one too.
    const holds = (k: string) => chosen.some((c) => c !== k && c.startsWith(k));
    const inScope = (k: string) => whole || chosen.some((c) => k === c || (!!s?.subfolders && k.startsWith(c)));
    return { whole, chosen, inScope, keeps: (k: string) => inScope(k) || holds(k) };
  };
  const was = covers(old);
  const now = covers(scope);
  // Read first: a locked or moved catalogue then changes nothing.
  const catalog = (await readCatalogTree(file)).folders.map((f) => slashed(f.path));
  const before = await setAsideCount(userId);
  const back: string[] = [];
  if (!now.whole)
    for (const folder of scope.folders)
      if (!was.chosen.includes(slashed(folder)))
        back.push(...(await chooseFolder(userId, folder.replace(/[\\/]$/, ""))));
  const inCatalog = new Set(catalog);
  const ignored = await pool.query<{ path: string }>(
    `SELECT path FROM ignored_library_folders WHERE user_id = $1 AND from_lightroom`,
    [userId],
  );
  const covered = ignored.rows
    .map((r) => r.path)
    .filter((p) => inCatalog.has(slashed(p)) && now.inScope(slashed(p)) && !was.keeps(slashed(p)));
  if (covered.length > 0)
    await pool.query(`DELETE FROM ignored_library_folders WHERE user_id = $1 AND path = ANY($2)`, [userId, covered]);
  back.push(...covered);
  const backPhotos = back.length > 0 ? Math.max(0, (await setAsideCount(userId)) - before) : 0;
  if (now.whole) return { leftOut: [], back, leftOutPhotos: 0, backPhotos };
  const outside = new Set(catalog.filter((k) => !now.keeps(k)));
  const leftOut = (await waitingFolders(userId)).map((f) => f.path).filter((p) => outside.has(slashed(p)));
  const leftOutPhotos = leftOut.length > 0 ? await ignoreFolders(userId, leftOut, true) : 0;
  return { leftOut, back, leftOutPhotos, backPhotos };
}

/** Saves a scope from any picker (the import page, Review, Settings), bringing Review in line
 *  unless `review` is false (Undo). Saved last, so a catalogue that can't be read changes nothing. */
async function saveScope(userId: string, file: string, scope: Scope, review = true) {
  const result = review
    ? await applyScopeToReview(userId, file, await savedScope(userId, file), scope)
    : { leftOut: [], back: [], leftOutPhotos: 0, backPhotos: 0 };
  await setInstallSetting(pool, scopeKey(userId, file), scope);
  cached = null;
  return result;
}

// "Import everything": the catalogue whose marks follow once its folders are imported. Kept on
// disk, so a restart mid-import still applies them.
const FOLLOW_UP = "lightroom_import_all";
type FollowUp = { userId: string; path: string; at: number };
const FOLLOW_UP_POLL_MS = 3000;
let following: Promise<void> | null = null;

/** Applies every kind of mark, Lifer's values winning, once the queued folders are in. Called when
 *  an import starts and at startup; one waiter at a time. */
export function applyAfterImport(): Promise<void> {
  following ??= (async () => {
    try {
      for (;;) {
        const next = await getInstallSetting<FollowUp>(pool, FOLLOW_UP);
        if (!next) return;
        if (
          (await inPlacePending(next.userId)) ||
          readJob.status.running ||
          applyJob.status.running ||
          inBothJob.status.running
        ) {
          await sleep(FOLLOW_UP_POLL_MS);
          continue;
        }
        if (existsSync(next.path))
          applyJob.start(async (ctx) => {
            ctx.update({ phase: "reading" });
            const changes = await readCatalog(next.path, next.userId, await savedScope(next.userId, next.path));
            cached = null;
            return applyChangeSet(ctx, next.userId, next.path, changes, new Set(GROUPS), false);
          });
        else log.warn("[lightroom] the catalogue is gone, so its marks weren't applied");
        await applyJob.settled();
        // A newer import started meanwhile keeps its own follow-up.
        if ((await getInstallSetting<FollowUp>(pool, FOLLOW_UP))?.at === next.at)
          await setInstallSetting(pool, FOLLOW_UP, null);
      }
    } catch (err) {
      log.warn({ err }, "[lightroom] couldn't apply the catalogue after its import");
    } finally {
      following = null;
    }
  })();
  return following;
}

const isFolder = (p: string) =>
  stat(p).then(
    (st) => st.isDirectory(),
    () => false,
  );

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
      const tree = await readCatalogTree(file);
      await setInstallSetting(pool, catalogKey(request.user!.id), file);
      return { ...tree, scope: await savedScope(request.user!.id, file) };
    },
  );

  app.get(
    "/lightroom/catalog",
    {
      ...guard,
      schema: {
        response: replies(
          Type.Object({ path: Nullable(Type.String({ description: "The catalogue last opened, while it's there" })) }),
        ),
      },
    },
    async (request) => {
      const file = await getInstallSetting<string>(pool, catalogKey(request.user!.id));
      return { path: file && existsSync(file) ? file : null };
    },
  );

  // Changes which photos the catalogue's imports and re-reads cover, from anywhere. Photos waiting in
  // Review from folders it now leaves out are ignored with them, so they leave Review too.
  app.post(
    "/lightroom/scope",
    {
      ...guard,
      schema: {
        body: Type.Object(
          {
            path: Type.String({ minLength: 1 }),
            scope: ScopeSchema,
            review: Type.Optional(
              Type.Boolean({
                description: "false: only save the scope, leaving Review's ignored folders as they are (Undo)",
              }),
            ),
          },
          { additionalProperties: false },
        ),
        response: replies(
          Type.Object({
            folders: Type.Array(Type.String(), { description: "Folders ignored, for Undo" }),
            restored: Type.Array(Type.String(), { description: "Folders no longer ignored, for Undo" }),
            photos: Type.Integer({ description: "Photos that took out of Review" }),
            restoredPhotos: Type.Integer({ description: "Photos it brought back to Review" }),
          }),
        ),
      },
    },
    async (request, reply) => {
      const file = catalogPath(request.body.path);
      if (!file) return reply.code(400).send({ error: "Choose a Lightroom Classic catalogue (a .lrcat file)" });
      const userId = request.user!.id;
      const { leftOut, back, leftOutPhotos, backPhotos } = await saveScope(
        userId,
        file,
        request.body.scope,
        request.body.review !== false,
      );
      return { folders: leftOut, restored: back, photos: leftOutPhotos, restoredPhotos: backPhotos };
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
      // A catalogue that can't be read is saved nothing: the read below says why.
      if (request.body.scope)
        await saveScope(userId, file, request.body.scope).catch((err: unknown) =>
          log.warn({ err }, "[lightroom] couldn't save the folder choice"),
        );
      const scope = request.body.scope ?? (await savedScope(userId, file));
      const started = readJob.start(async (ctx) => {
        ctx.update({ phase: "reading" });
        const changes = await readCatalog(file, userId, scope);
        await checkCopies(ctx, userId, changes);
        cached = { path: file, userId, changes };
        const offlineFolders: string[] = [];
        for (const f of changes.addFolders) if (!(await isFolder(f))) offlineFolders.push(f);
        // The path as chosen, which the page matches on: `file` is resolved (macOS's /var is /private/var).
        return { path: request.body.path, preview: { ...buildPreview(changes), offlineFolders } };
      });
      if (!started) return reply.code(409).send({ error: "A catalogue is already being read" });
      return { ok: true };
    },
  );

  app.get("/lightroom/preview", { ...guard, schema: { response: replies(Job) } }, async () => readJob.status);

  app.post(
    "/lightroom/moved-folder",
    {
      ...guard,
      schema: {
        description:
          "A catalogue folder that isn't where the catalogue says (another drive letter, another computer): where it is now, remembered for this catalogue. Read the catalogue again to see its photos",
        body: Type.Object(
          {
            path: Type.String({ minLength: 1 }),
            from: Type.String({ minLength: 1, maxLength: 4096, description: "The folder as the catalogue has it" }),
            to: Type.String({ minLength: 1, maxLength: 4096, description: "Where it is now" }),
          },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const file = catalogPath(request.body.path);
      if (!file) return reply.code(400).send({ error: "Choose a Lightroom Classic catalogue (a .lrcat file)" });
      if (!path.isAbsolute(request.body.to)) return reply.code(400).send({ error: "Pick a folder" });
      const to = assertAllowedPath(request.body.to);
      if (!(await isFolder(to))) return reply.code(400).send({ error: "That folder isn't there" });
      // A folder found before and missing again is shown where it was found: its catalogue folder is replaced.
      const from = await catalogFolder(request.user!.id, file, request.body.from);
      const fit = await fitMovedFolder(file, from, to);
      if (!fit)
        return reply
          .code(400)
          .send({ error: "This catalogue's photos aren't in that folder. Choose the folder they're in." });
      await saveMovedFolder(request.user!.id, file, from, fit);
      return { ok: true };
    },
  );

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
      if (readJob.status.running) return reply.code(409).send({ error: "Wait for the catalogue to finish" });
      const groups = new Set<Group>(request.body.groups);
      const started = applyJob.start(async (ctx) => {
        // Read afresh: Lifer's tags, ratings and flags may have changed since the preview.
        const changes = await readCatalog(file, userId, await savedScope(userId, file));
        cached = null;
        return applyChangeSet(ctx, userId, file, changes, groups, request.body.lightroomWins);
      });
      if (!started) return reply.code(409).send({ error: "An import is already running" });
      return { ok: true };
    },
  );

  app.get("/lightroom/apply", { ...guard, schema: { response: replies(Job) } }, async () => applyJob.status);

  app.post(
    "/lightroom/import-all",
    {
      ...guard,
      schema: {
        description:
          "Imports the catalogue's folders where they are, once the species lists are in, then applies every kind of mark (Lifer's values win). Survives a restart",
        body: Type.Object(
          {
            path: Type.String({ minLength: 1 }),
            folders: Type.Array(Type.String({ minLength: 1, maxLength: 4096 }), { minItems: 1, maxItems: 10_000 }),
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
      const { addFiles } =
        cached?.path === file && cached.userId === userId
          ? cached.changes
          : await readCatalog(file, userId, await savedScope(userId, file));
      const folders: string[] = [];
      const files: Record<string, string[]> = {};
      for (const folder of request.body.folders) {
        // A folder on a drive that isn't connected, or from another system ("E:/" on a Mac), is left
        // for later rather than waited on.
        if (!path.isAbsolute(folder)) continue;
        const allowed = assertAllowedPath(folder);
        if (!(await isFolder(allowed))) continue;
        folders.push(allowed);
        // A chosen scope brings just its photos, not the rest of their folders.
        if (addFiles)
          files[allowed] = (addFiles[folder] ?? []).map((f) => path.join(allowed, path.relative(folder, f)));
      }
      if (folders.length === 0)
        return reply
          .code(400)
          .send({ error: "None of the catalogue's folders are there. Connect the drive that holds them." });
      await setInstallSetting(pool, FOLLOW_UP, { userId, path: file, at: Date.now() } satisfies FollowUp);
      await queueInPlace(userId, folders, files);
      void applyAfterImport();
      return { ok: true };
    },
  );

  app.get(
    "/lightroom/import-all",
    {
      ...guard,
      schema: {
        response: replies(
          Type.Object({
            waiting: Type.Boolean({ description: "Marks still to apply once the photos are in" }),
            path: Nullable(Type.String({ description: "The catalogue they're from, while waiting" })),
          }),
        ),
      },
    },
    async (request) => {
      const next = await getInstallSetting<FollowUp>(pool, FOLLOW_UP);
      const waiting = next?.userId === request.user!.id;
      return { waiting, path: waiting ? next!.path : null };
    },
  );

  app.get(
    "/lightroom/plugin",
    {
      ...guard,
      schema: {
        response: replies(
          Type.Object({
            available: Type.Boolean({
              description: "False on Linux, without Lightroom Classic, or with no plugin bundled",
            }),
            installed: Type.Union([Type.Literal("none"), Type.Literal("older"), Type.Literal("current")]),
            folder: Nullable(Type.String()),
          }),
        ),
      },
    },
    async () => pluginState(),
  );

  app.post("/lightroom/plugin", { ...guard, schema: { response: replies(Ok) } }, async (_request, reply) => {
    try {
      await installPlugin();
    } catch (err) {
      if (err instanceof PluginFolderError) return reply.code(409).send({ error: err.message });
      throw err;
    }
    log.info("Installed the Lightroom Classic plugin");
    return { ok: true };
  });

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
        querystring: PathBody,
        response: replies(
          Type.Object({
            last: Nullable(Type.Object({ createdAt: Type.String(), photos: Type.Integer(), albums: Type.Integer() })),
          }),
        ),
      },
    },
    async (request) => ({ last: await undoSummary(request.user!.id, assertAllowedPath(request.query.path)) }),
  );

  // Per catalogue: a catalogue's page undoes only its own imports. Its file may be gone by now.
  app.post(
    "/lightroom/undo",
    { ...guard, schema: { body: PathBody, response: replies(Ok) } },
    async (request, reply) => {
      if (applyJob.status.running) return reply.code(409).send({ error: "Wait for the import to finish" });
      if (!(await undoImport(request.user!.id, assertAllowedPath(request.body.path))))
        return reply.code(404).send({ error: "Nothing to undo" });
      log.info("Undid the last Lightroom import");
      return { ok: true };
    },
  );
}
