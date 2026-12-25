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
import { applyChangeSet, undoImport, undoSummary, undoSync, type ApplyResult } from "./apply.js";
import { actOnInBoth, checkCopies, IN_BOTH_ACTIONS, undoInBoth, type InBothResult } from "./inBoth.js";
import { getInstallSetting, setInstallSetting } from "../../lib/installSettings.js";
import { inPlacePending, queueInPlace } from "../../library/routes.js";
import { chooseFolders, netChosen, unreadableReply } from "../../library/setAside.js";

class FolderUnreadable extends Error {}
import {
  catalogFolder,
  currentFolder,
  fitMovedFolder,
  pathKey,
  readCatalog,
  readCatalogKeywords,
  readCatalogTree,
  relocate,
  savedScope,
  saveMovedFolder,
  scopeKey,
  within,
} from "./catalog.js";
import { installPlugin, PluginFolderError, pluginState } from "./plugin.js";
import { lightroomFeedRoutes, settleFeedPause } from "./feed.js";
import { lightroomLibraryRoutes } from "./libraryFeed.js";
import { buildPreview, GROUPS, type Group, type Preview } from "./plan.js";
import type { Roots } from "./keywordMap.js";
import { LR_EPOCH_S, settlePaused, startLightroomWatch, syncJob, syncSummary } from "./watch.js";
import type { ChangeSet, Scope } from "./types.js";
import { userModes } from "../../lib/modes.js";

type Read = { path: string; preview: Preview & { offlineFolders: string[] } };

const readJob = createJob<Read, { processed: number | null }>("lightroom-read", { processed: null });
const applyJob = createJob<ApplyResult, { processed: number | null }>("lightroom-apply", { processed: null });
const inBothJob = createJob<InBothResult, { processed: number | null }>("lightroom-in-both", { processed: null });

// The last catalogue read, reused by the in-both fix; dropped once anything is applied.
let cached: { path: string; userId: string; changes: ChangeSet } | null = null;
// Bumped by every scope save, so a read that started before one reads again with the new scope.
let scopeSaves = 0;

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

const RootName = Type.String({ minLength: 1, maxLength: 500 });
const SyncRoots = Type.Object(
  { species: RootName, event: RootName, team: RootName, player: RootName, place: RootName },
  { additionalProperties: false, description: 'The keyword each kind lives under; "A > B" points at a nested one' },
);
const SyncSummary = Type.Object({
  error: Nullable(Type.String({ description: "Why the last read failed" })),
  paused: Nullable(
    Type.Object({
      at: Type.String(),
      photos: Type.Integer(),
      adds: Type.Integer(),
      removals: Type.Integer(),
      merges: Type.Array(Type.Object({ from: Type.String(), into: Type.String() }), {
        description: "Events a Lightroom keyword merge would fold into another, waiting to be confirmed",
      }),
    }),
  ),
  toLightroom: Nullable(
    Type.Object(
      { at: Type.String(), removals: Type.Integer() },
      { description: "Keyword removals the Lightroom plugin is holding back until the person chooses" },
    ),
  ),
  batches: Type.Array(
    Type.Object({
      batch: Uuid(),
      at: Type.String(),
      photos: Type.Integer(),
      tagsAdded: Type.Integer(),
      tagsRemoved: Type.Integer(),
      species: Type.Integer(),
      events: Type.Integer(),
      newEvents: Type.Array(Type.Object({ id: Uuid(), name: Type.String() })),
      twoEvents: Type.Array(
        Type.Object({
          captureId: Uuid(),
          kept: Type.String(),
          dropped: Type.Array(Type.String()),
        }),
      ),
    }),
  ),
});

// The catalogue last opened, so Review and Settings can change its folders without choosing it again.
const catalogKey = (userId: string) => `lightroom_catalog:${userId}`;

/** Saves a scope from any picker (the import page, Review, Settings). Choosing wins, as in a folder
 *  import: a newly chosen folder inside a folder ignored in Review is narrowed out of that ignore
 *  (chooseFolder), unless `review` is false (Undo). Answers the rules removed and added, for Undo.
 *  The catalogue is read first and the scope saved last, so one that can't be read changes nothing. */
async function saveScope(userId: string, file: string, scope: Scope, review = true) {
  const slashed = (p: string) => pathKey(p).replace(/\/?$/, "/");
  if (review) await readCatalogTree(file);
  const old = await savedScope(userId, file);
  const before = old && old.folders.length > 0 && old.collections.length === 0 ? old.folders.map(slashed) : [];
  const fresh =
    review && scope.collections.length === 0 ? scope.folders.filter((f) => !before.includes(slashed(f))) : [];
  // Chosen where each folder is now: a read finds a moved folder's photos there, and filters them there.
  const here = await Promise.all(fresh.map((f) => currentFolder(userId, file, f.replace(/[\\/]$/, ""))));
  const { chosen, unreadable } = await chooseFolders(userId, here);
  // Saved anyway, it would count as chosen and never be tried again while its ignore stays.
  if (unreadable) throw new FolderUnreadable(unreadable);
  await setInstallSetting(pool, scopeKey(userId, file), scope);
  cached = null;
  scopeSaves++;
  const { removed, added } = netChosen(chosen);
  return { unignored: removed, ignored: added };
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

/** Keep in step's once-a-minute look; it waits while a catalogue import or fix is running. */
export function startLightroomSync(): void {
  startLightroomWatch(() => readJob.status.running || applyJob.status.running || inBothJob.status.running);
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
  await app.register(lightroomFeedRoutes);
  await app.register(lightroomLibraryRoutes);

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

  // Changes which photos the catalogue's imports and re-reads cover, from the import page, Review or
  // Settings. A newly chosen folder comes out of a folder ignored in Review.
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
            unignored: Type.Array(
              Type.Object({
                path: Type.String(),
                volumeId: Nullable(Type.String()),
                volumeRelativePath: Nullable(Type.String()),
              }),
              {
                description:
                  "Ignored folders it removed, as stored, for Undo (POST /library/set-aside/folders/restore)",
              },
            ),
            ignored: Type.Array(Type.String(), {
              description: "Folders beside a chosen one, ignored in place of a removed folder, for Undo",
            }),
          }),
        ),
      },
    },
    async (request, reply) => {
      const file = catalogPath(request.body.path);
      if (!file) return reply.code(400).send({ error: "Choose a Lightroom Classic catalogue (a .lrcat file)" });
      const userId = request.user!.id;
      try {
        return await saveScope(userId, file, request.body.scope, request.body.review !== false);
      } catch (err) {
        if (!(err instanceof FolderUnreadable)) throw err;
        return reply.code(409).send(unreadableReply(err.message));
      }
    },
  );

  app.post(
    "/lightroom/preview",
    {
      ...guard,
      schema: {
        body: Type.Object({ path: Type.String({ minLength: 1 }) }, { additionalProperties: false }),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const file = catalogPath(request.body.path);
      if (!file) return reply.code(400).send({ error: "Choose a Lightroom Classic catalogue (a .lrcat file)" });
      const userId = request.user!.id;
      if (readJob.status.running) return reply.code(409).send({ error: "A catalogue is already being read" });
      const started = readJob.start(async (ctx) => {
        ctx.update({ phase: "reading" });
        let changes: ChangeSet;
        let offlineFolders: string[];
        let saves: number;
        // Everything up to caching is redone when a scope save lands meanwhile.
        do {
          saves = scopeSaves;
          changes = await readCatalog(file, userId, await savedScope(userId, file));
          await checkCopies(ctx, userId, changes);
          offlineFolders = [];
          for (const f of changes.addFolders) if (!(await isFolder(f))) offlineFolders.push(f);
        } while (saves !== scopeSaves);
        cached = { path: file, userId, changes };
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
      // A scope folder the move touches is chosen where it is now, as saving the scope would have.
      const scope = await savedScope(request.user!.id, file);
      const touched =
        scope && scope.collections.length === 0
          ? scope.folders
              .map((f) => f.replace(/[\\/]$/, ""))
              .flatMap((f) => (within(f, from) ? [fit] : within(from, f) ? [relocate({ [from]: fit }, f)] : []))
          : [];
      const { unreadable } = await chooseFolders(request.user!.id, [...new Set(touched)]);
      if (unreadable) return reply.code(409).send(unreadableReply(unreadable));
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
      if (syncJob.status.running) return reply.code(409).send({ error: "Wait for Keep in step to finish" });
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
  app.get(
    "/lightroom/sync",
    {
      ...guard,
      schema: {
        description: "Each catalogue read so far and its Keep in step settings",
        response: replies(
          Type.Object({
            catalogs: Type.Array(
              Type.Object({
                catalogUuid: Type.String(),
                path: Type.String(),
                roots: SyncRoots,
                ignored: Type.Array(Type.String()),
                keepInStep: Type.Boolean(),
                readThrough: Nullable(Type.String({ description: "The newest Lightroom change read so far" })),
                paused: Type.Boolean({
                  description: "A read that would remove many keywords or merge events waits to be applied",
                }),
                albums: Type.Array(Uuid(), { description: "The albums kept as collections in Lightroom" }),
                albumSet: Nullable(Type.String({ description: "Their collection set; null is the app's name" })),
              }),
            ),
            running: Type.Boolean(),
          }),
        ),
      },
    },
    async (request) => {
      const res = await pool.query<{
        catalog_uuid: string;
        path: string;
        roots: Roots;
        ignored: string[];
        keep_in_step: boolean;
        read_through: number | null;
        paused: boolean;
        albums: string[];
        album_set: string | null;
      }>(
        `SELECT catalog_uuid, path, roots, ignored, keep_in_step, read_through, paused IS NOT NULL AS paused, albums, album_set
         FROM lightroom_catalogs WHERE user_id = $1 ORDER BY updated_at DESC`,
        [request.user!.id],
      );
      return {
        catalogs: res.rows.map((r) => ({
          catalogUuid: r.catalog_uuid,
          path: r.path,
          roots: r.roots,
          ignored: r.ignored,
          keepInStep: r.keep_in_step,
          readThrough: r.read_through === null ? null : new Date((r.read_through + LR_EPOCH_S) * 1000).toISOString(),
          paused: r.paused,
          albums: r.albums,
          albumSet: r.album_set,
        })),
        running: syncJob.status.running,
      };
    },
  );

  app.put(
    "/lightroom/sync",
    {
      ...guard,
      schema: {
        body: Type.Object(
          {
            catalogUuid: Type.String({ minLength: 1, maxLength: 200 }),
            keepInStep: Type.Optional(Type.Boolean()),
            roots: Type.Optional(SyncRoots),
            ignored: Type.Optional(
              Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
                maxItems: 50_000,
                description: "Lightroom keyword ids never read",
              }),
            ),
            albums: Type.Optional(Type.Array(Uuid(), { maxItems: 10_000 })),
            albumSet: Type.Optional(Nullable(Type.String({ minLength: 1, maxLength: 200 }))),
          },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const { catalogUuid, keepInStep, roots, ignored, albums, albumSet } = request.body;
      // New photos go across only from the first time Keep in step is agreed, never the library before it.
      const res = await pool.query(
        `UPDATE lightroom_catalogs SET keep_in_step = COALESCE($3, keep_in_step), roots = COALESCE($4, roots),
                ignored = COALESCE($5, ignored), albums = COALESCE($6, albums),
                album_set = CASE WHEN $7 THEN $8 ELSE album_set END,
                adds_since = CASE WHEN $3 THEN COALESCE(adds_since, now()) ELSE adds_since END, updated_at = now()
         WHERE user_id = $1 AND catalog_uuid = $2`,
        [
          request.user!.id,
          catalogUuid,
          keepInStep ?? null,
          roots ? JSON.stringify(roots) : null,
          ignored ?? null,
          albums ?? null,
          albumSet !== undefined,
          albumSet ?? null,
        ],
      );
      if (!res.rowCount) return reply.code(404).send({ error: "Read that catalogue first" });
      return { ok: true };
    },
  );

  app.get(
    "/lightroom/sync/summary",
    {
      ...guard,
      schema: {
        description: "What Keep in step changed lately, newest first, and a read waiting to be applied",
        querystring: Type.Object({ catalog: Type.String({ minLength: 1, maxLength: 200 }) }),
        response: replies(SyncSummary),
      },
    },
    async (request) => syncSummary(request.user!.id, request.query.catalog),
  );

  const CatalogQuery = Type.Object({ catalog: Type.String({ minLength: 1, maxLength: 200 }) });
  const catalogRow = async (userId: string, uuid: string) =>
    (
      await pool.query<{ path: string; feed_cursor: Date | null }>(
        `SELECT path, feed_cursor FROM lightroom_catalogs WHERE user_id = $1 AND catalog_uuid = $2`,
        [userId, uuid],
      )
    ).rows[0];

  app.get(
    "/lightroom/sync/keywords",
    {
      ...guard,
      schema: {
        description: "The catalogue's own keywords, for choosing where each kind lives and which are never read",
        querystring: CatalogQuery,
        response: replies(
          Type.Object({ keywords: Type.Array(Type.Object({ uuid: Type.String(), path: Type.String() })) }),
        ),
      },
    },
    async (request, reply) => {
      const row = await catalogRow(request.user!.id, request.query.catalog);
      if (!row) return reply.code(404).send({ error: "Read that catalogue first" });
      if (!existsSync(row.path)) return reply.code(404).send({ error: "The catalogue isn't where it was" });
      return { keywords: await readCatalogKeywords(row.path) };
    },
  );

  app.get(
    "/lightroom/sync/preview",
    {
      ...guard,
      schema: {
        description: "What turning Keep in step on would first write into Lightroom: nothing is written until it's on",
        querystring: CatalogQuery,
        response: replies(
          Type.Object({
            firstSync: Type.Boolean({ description: "Nothing has been written into this catalogue yet" }),
            photos: Type.Integer({ description: "Photos that would get keywords" }),
            keywords: Type.Integer({ description: "At most this many keywords; fewer where Lightroom has them" }),
          }),
        ),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const row = await catalogRow(userId, request.query.catalog);
      if (!row) return reply.code(404).send({ error: "Read that catalogue first" });
      // As the feed sends them: confirmed species, events outside Wildlife, tags and a place.
      const eventsOn = (await userModes(userId)).some((m) => m !== "wildlife");
      const res = await pool.query<{ photos: number; keywords: number }>(
        `SELECT count(*) FILTER (WHERE n > 0)::int AS photos, coalesce(sum(n), 0)::int AS keywords
         FROM (SELECT (CASE WHEN c.domain = 'wildlife' AND c.identification_state = 'confirmed' AND c.species_id IS NOT NULL
                            THEN 1 + (SELECT count(*) FROM capture_species cs WHERE cs.capture_id = c.id AND cs.species_id <> c.species_id)
                            ELSE 0 END)
                    + (CASE WHEN $3 AND t.id IS NOT NULL THEN 1 ELSE 0 END)
                    + coalesce(cardinality(c.tags), 0)
                    + (CASE WHEN c.region_id IS NOT NULL OR nullif(trim(c.location_label), '') IS NOT NULL THEN 1 ELSE 0 END) AS n
               FROM lightroom_photos lp JOIN captures_all c ON c.id = lp.capture_id AND c.deleted_at IS NULL
               LEFT JOIN trips t ON t.id = c.trip_id AND t.kind = 'event'
               WHERE lp.user_id = $1 AND lp.catalog_uuid = $2) p`,
        [userId, request.query.catalog, eventsOn],
      );
      return { firstSync: row.feed_cursor === null, ...res.rows[0] };
    },
  );

  app.post(
    "/lightroom/sync/undo",
    {
      ...guard,
      schema: { body: Type.Object({ batch: Uuid() }, { additionalProperties: false }), response: replies(Ok) },
    },
    async (request, reply) => {
      if (syncJob.status.running) return reply.code(409).send({ error: "Wait for Keep in step to finish" });
      if (!(await undoSync(request.user!.id, request.body.batch, request.log)))
        return reply.code(404).send({ error: "Nothing to undo" });
      return { ok: true };
    },
  );

  app.post(
    "/lightroom/sync/paused",
    {
      ...guard,
      schema: {
        description: "Applies a paused read, or skips it so its removals aren't asked again",
        body: Type.Object(
          {
            catalogUuid: Type.String({ minLength: 1, maxLength: 200 }),
            apply: Type.Boolean(),
            toLightroom: Type.Optional(
              Type.Boolean({ description: "Settles the removals held back on the way to Lightroom instead" }),
            ),
          },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { catalogUuid, apply, toLightroom } = request.body;
      const waiting = await pool.query(
        `SELECT 1 FROM lightroom_catalogs WHERE user_id = $1 AND catalog_uuid = $2
           AND (CASE WHEN $3 THEN feed_paused IS NOT NULL AND feed_paused->>'approved' = 'false' ELSE paused IS NOT NULL END)`,
        [userId, catalogUuid, toLightroom === true],
      );
      if (!waiting.rowCount) return reply.code(404).send({ error: "Nothing is waiting" });
      const started = syncJob.start(async () => {
        if (toLightroom) {
          await settleFeedPause(userId, catalogUuid, apply);
          return { batch: null, paused: false, photos: 0 };
        }
        const batch = await settlePaused(userId, catalogUuid, apply);
        return { batch: batch || null, paused: false, photos: 0 };
      });
      if (!started) return reply.code(409).send({ error: "Wait for Keep in step to finish" });
      return { ok: true };
    },
  );
}
