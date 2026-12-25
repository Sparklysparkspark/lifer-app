// Files a connected app sends by path (imports.write, desktop only), imported where they are with
// the folders kept as they are: Lightroom's Send selection, which never makes copies.
import { stat } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { DATA_DIR, SINGLE_USER_MODE } from "@lifer/core/config.js";
import { pool } from "@lifer/core/db.js";
import { mapWithConcurrency } from "@lifer/core/lib/concurrency.js";
import { log } from "@lifer/core/lib/log.js";
import { requireScope } from "../auth/session.js";
import { Nullable, replies, Uuid, withSchemas } from "../lib/schema.js";
import { appName } from "../lib/appBuild.js";
import { libraryMoving, scanRunning, scanSettled, startFolderImport } from "../library/routes.js";
import { chooseFolders, unchooseFolders, unreadableReply } from "../library/setAside.js";
import { linkPhotos } from "../integrations/lightroom/apply.js";
import { quickHash } from "../movedPhotos/fingerprint.js";
import { registerDrive, tagWithRegisteredVolume } from "../storageVolumes/resolve.js";
import { isSameVolumeAsDataDir, mountPathFor } from "../storageVolumes/volumeIdentity.js";
import { personalFolderRefusal, trackAppImport } from "./folderRoutes.js";

const MAX_FILES = 10_000;
const HASHES_AT_ONCE = 8;

const Body = Type.Object(
  {
    paths: Type.Array(Type.String({ minLength: 1, maxLength: 4096 }), {
      minItems: 1,
      maxItems: MAX_FILES,
      description: "Absolute file paths",
    }),
    mode: Type.Literal("in-place", { description: "Files stay where they are; nothing is copied" }),
    catalog: Type.Optional(
      Type.String({ minLength: 1, maxLength: 4096, description: "The Lightroom catalogue (.lrcat) they're from" }),
    ),
    uuids: Type.Optional(
      Type.Record(Type.String({ minLength: 1, maxLength: 4096 }), Type.String({ minLength: 1, maxLength: 64 }), {
        maxProperties: MAX_FILES,
        description: "Lightroom's id for each photo, by its path as sent",
      }),
    ),
  },
  { additionalProperties: false },
);
const Started = Type.Object({
  id: Nullable(Type.String({ description: "The import, for /imports/v1/jobs/:id" })),
  mode: Type.Literal("in-place"),
  inBoth: Type.Array(Type.Object({ path: Type.String(), captureId: Uuid() }), {
    description: "Always empty: files Lifer holds a copy of are listed in the job's `inBoth` once checked",
  }),
});

/** The folder holding every one of `dirs`. */
function commonFolder(dirs: string[]): string {
  let common = dirs[0];
  for (const dir of dirs)
    while (common !== path.dirname(common) && path.relative(common, dir).startsWith(".."))
      common = path.dirname(common);
  return common;
}

/** Each file Lifer holds as a copy at another path, with that photo. Files already held where they
 *  are aren't read again. */
async function heldElsewhere(userId: string, files: string[]): Promise<{ path: string; captureId: string }[]> {
  const inPlace = await pool.query<{ ref: string }>(
    `SELECT ref FROM originals WHERE user_id = $1 AND ref = ANY($2::text[])`,
    [userId, files],
  );
  const held = new Set(inPlace.rows.map((r) => r.ref));
  const hashed = await mapWithConcurrency(
    files.filter((f) => !held.has(f)),
    HASHES_AT_ONCE,
    // A file gone meanwhile is left to the import, which reports it.
    async (file) => {
      const size = (await stat(file).catch(() => null))?.size;
      return size === undefined ? null : { file, hash: await quickHash(file, size).catch(() => null) };
    },
  );
  const sums = hashed.filter((h) => h?.hash);
  if (sums.length === 0) return [];
  const res = await pool.query<{ file: string; capture_id: string }>(
    `SELECT DISTINCT ON (v.file) v.file, c.id AS capture_id
       FROM jsonb_to_recordset($2::jsonb) AS v(file text, hash text)
       JOIN originals o ON o.user_id = $1 AND (o.fp_quick_hash = v.hash OR o.source_quick_hash = v.hash) AND o.ref <> v.file
       JOIN library_captures c ON c.id = o.capture_id
      ORDER BY v.file, c.created_at, c.id`,
    [userId, JSON.stringify(sums)],
  );
  return res.rows.map((r) => ({ path: r.file, captureId: r.capture_id }));
}

/** A drive Lifer doesn't know yet joins Library locations, so its photos are found when it's back. */
async function registerDrivesOf(userId: string, dirs: string[]): Promise<void> {
  const mounts = new Map<string, string>();
  for (const dir of dirs) {
    if ((await tagWithRegisteredVolume(userId, dir)).volumeId) continue;
    const mount = await mountPathFor(dir);
    if (mount !== "/" && !mounts.has(mount)) mounts.set(mount, dir);
  }
  for (const [mount, dir] of mounts)
    if (!(await isSameVolumeAsDataDir(mount, DATA_DIR)))
      await registerDrive(userId, dir, path.basename(mount) || mount).catch(() => null);
}

export async function filesImportRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.post(
    "/imports/v1/files",
    {
      preValidation: requireScope("imports.write"),
      schema: {
        description:
          "Imports files where they are, folders kept as they are, as a background import. Files Lifer holds a copy of come back as inBoth instead",
        body: Body,
        response: replies(Started, 202),
      },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE)
        return reply.code(400).send({ error: `Sending files in place is for the ${appName()} desktop app.` });
      const files: string[] = [];
      for (const sent of new Set(request.body.paths)) {
        if (!path.isAbsolute(sent)) return reply.code(400).send({ error: "Each path must be an absolute file path." });
        const file = path.resolve(sent);
        const refusal = personalFolderRefusal(path.dirname(file));
        if (refusal) return reply.code(400).send({ error: refusal });
        if (!(await stat(file).catch(() => null))?.isFile())
          return reply.code(400).send({ error: `${path.basename(file)} isn't there any more.` });
        files.push(file);
      }
      const userId = request.user!.id;
      if (libraryMoving()) return reply.code(409).send({ error: "Wait for the library move to finish." });
      if (scanRunning()) return reply.code(409).send({ error: "An import is already running." });

      const dirs = [...new Set(files.map((f) => path.dirname(f)))];
      await registerDrivesOf(userId, dirs);
      // Sending a file wins over an ignored folder holding it, as choosing a folder does.
      const { chosen, unreadable } = await chooseFolders(userId, dirs);
      if (unreadable) return reply.code(409).send(unreadableReply(unreadable));
      const root = commonFolder(dirs);
      const keyId = request.apiKeyId ?? null;
      // Reading every file for the copy check is slow on a network drive, so the job does it.
      const narrow = async (all: string[]) => {
        const inBoth = await heldElsewhere(userId, all);
        const copies = new Set(inBoth.map((b) => b.path));
        return { keep: all.filter((f) => !copies.has(f)), inBoth };
      };
      const started = startFolderImport(userId, root, false, keyId, { domain: null, tagging: null, narrow }, files);
      if (!started) {
        await unchooseFolders(userId, chosen);
        return reply.code(409).send({ error: "An import is already running." });
      }
      const { catalog, uuids } = request.body;
      if (catalog && uuids)
        void scanSettled()
          .then(async () => {
            const known = await pool.query<{ catalog_uuid: string }>(
              `SELECT catalog_uuid FROM lightroom_catalogs WHERE user_id = $1 AND path = $2`,
              [userId, catalog],
            );
            const catalogUuid = known.rows[0]?.catalog_uuid;
            if (!catalogUuid) return;
            const byPath = new Map(Object.entries(uuids).map(([p, id]) => [path.resolve(p), id]));
            const rows = started.filed.flatMap((f) => {
              const file = path.join(root, f.relativePath);
              const imageUuid = byPath.get(file);
              return imageUuid ? [{ captureId: f.captureId, imageUuid, path: file }] : [];
            });
            await linkPhotos(pool, userId, catalogUuid, rows);
          })
          .catch((err: unknown) => log.warn({ err }, "Couldn't link sent photos to their Lightroom catalogue"));
      return reply.code(202).send({ id: trackAppImport(started, keyId, root), mode: "in-place", inBoth: [] });
    },
  );
}
