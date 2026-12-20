// Importing a folder again (knownFiles.ts): the batch lookup the Import page runs before uploading,
// the memory of photos left out, and on the desktop the folders imported from.
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { originalSharpOptions } from "@lifer/core/lib/imageLimits.js";
import { extractEmbeddedPreview } from "./exif.js";
import { stageLocalFile } from "../lib/tusUploads.js";
import { Type } from "typebox";
import { SINGLE_USER_MODE } from "@lifer/core/config.js";
import { pool } from "@lifer/core/db.js";
import { assertAllowedPath, isDirectory } from "@lifer/core/lib/allowedPaths.js";
import { requireAuth } from "../auth/session.js";
import { DateTime, Nullable, Ok, replies, withSchemas } from "../lib/schema.js";
import { inSourceFolder, isImportableName, knownFingerprints, lookAtFolder, rememberSkipped } from "./knownFiles.js";
import { clearKnownSources } from "./sourceTrash.js";
import { TrashReason } from "./responses.js";
import { isShellRequest, rememberPicked, wasPicked } from "./pickedFiles.js";

const MAX_BATCH = 2000;
// Pick grid thumbnails: about a tile's width on a high-density screen.
const THUMB_PX = 360;
const LARGE_PX = 2048;

/** A file the import screen may read by its path: an importable file inside a folder the user
 *  imported from, or one picked in the desktop's Choose files dialog. */
export async function isAllowedSource(userId: string, file: string): Promise<boolean> {
  return isImportableName(file) && (wasPicked(file) || (await inSourceFolder(userId, file)));
}
// Formats sharp reads itself; anything else (RAW, HEIC) shows the preview inside it.
const DECODES_DIRECTLY = /\.(jpe?g|png|webp|avif|tiff?)$/i;
const MAX_PICKED = 20_000;
const Fingerprint = Type.String({
  pattern: "^[0-9a-f]{40}$",
  description: "sha1 (hex) of the file's size in decimal, its first 64 KB and its last 64 KB",
});
const Reason = Type.Enum(["removed", "not_wildlife", "no_animal"], {
  description: "Why it was left out: removed by hand, not wildlife, or marked No animal",
});
// Sets of folders past this many are forgotten, oldest first.
const SETS_KEPT = 8;

const PathBody = Type.Object(
  { path: Type.String({ minLength: 1, description: "A folder on this computer" }) },
  { additionalProperties: false },
);
const Match = Nullable(
  Type.Object(
    {
      photoId: Nullable(Type.String()),
      speciesId: Type.String(),
      commonName: Nullable(Type.String()),
      scientificName: Type.String(),
    },
    { description: "The library photo an imported file became" },
  ),
);
const FolderFile = Type.Object({
  path: Type.String(),
  name: Type.String(),
  size: Type.Number(),
  mtimeMs: Type.Number(),
  fingerprint: Nullable(Fingerprint),
  status: Type.Enum(["new", "imported", "skipped"]),
  match: Match,
  edited: Type.Boolean({ description: "Imported before at this path, changed since" }),
});

export async function knownFilesRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.post(
    "/uploads/known",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            fingerprints: Type.Array(Fingerprint, {
              maxItems: MAX_BATCH,
              description: "Quick fingerprints of picked files, up to 2,000 per request",
            }),
          },
          { additionalProperties: false },
        ),
        response: replies(
          Type.Object({
            known: Type.Array(
              Type.Object({
                fingerprint: Type.String(),
                status: Type.Enum(["imported", "skipped"]),
                reason: Nullable(Reason),
                match: Match,
              }),
              { description: "Only the fingerprints already imported or left out before; the rest are new" },
            ),
          }),
        ),
      },
    },
    async (request) => {
      const known = await knownFingerprints(request.user!.id, request.body.fingerprints);
      return { known: [...known].map(([fingerprint, k]) => ({ fingerprint, ...k })) };
    },
  );

  app.post(
    "/uploads/skipped",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            files: Type.Array(
              Type.Object(
                {
                  fingerprint: Fingerprint,
                  name: Type.String({ minLength: 1, maxLength: 1024 }),
                  size: Type.Integer({ minimum: 0 }),
                  reason: Reason,
                },
                { additionalProperties: false },
              ),
              { maxItems: MAX_BATCH, description: "Photos left out of an import, offered again only after Forget" },
            ),
          },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request) => {
      await rememberSkipped(request.user!.id, request.body.files);
      return { ok: true };
    },
  );

  app.get(
    "/uploads/skipped",
    {
      preValidation: requireAuth,
      schema: {
        response: replies(
          Type.Object({
            total: Type.Integer(),
            files: Type.Array(
              Type.Object({
                fingerprint: Type.String(),
                name: Type.String(),
                size: Type.Number(),
                reason: Reason,
                createdAt: DateTime(),
              }),
              { description: "The most recent 1,000" },
            ),
          }),
        ),
      },
    },
    async (request) => {
      const userId = request.user!.id;
      const [files, total] = await Promise.all([
        pool.query<{ fingerprint: string; name: string; size: string; reason: string; created_at: Date }>(
          `SELECT fingerprint, name, size, reason, created_at FROM import_skipped_files
            WHERE user_id = $1 ORDER BY created_at DESC, name LIMIT 1000`,
          [userId],
        ),
        pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM import_skipped_files WHERE user_id = $1`, [userId]),
      ]);
      return {
        total: total.rows[0].n,
        files: files.rows.map((r) => ({
          fingerprint: r.fingerprint,
          name: r.name,
          size: Number(r.size),
          reason: r.reason as "removed" | "not_wildlife" | "no_animal",
          createdAt: r.created_at.toISOString(),
        })),
      };
    },
  );

  app.post(
    "/uploads/skipped/forget",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            fingerprints: Type.Optional(Type.Array(Type.String(), { maxItems: MAX_BATCH })),
            all: Type.Optional(Type.Boolean({ description: "Forget every left-out photo" })),
          },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request) => {
      const { fingerprints = [], all } = request.body;
      await pool.query(
        `DELETE FROM import_skipped_files WHERE user_id = $1 AND ($3 OR fingerprint = ANY($2::text[]))`,
        [request.user!.id, fingerprints, all === true],
      );
      return { ok: true };
    },
  );

  // --- Desktop: folders imported from. The server is this computer, so it can read them. ---

  app.get(
    "/uploads/source-folders",
    {
      preValidation: requireAuth,
      schema: {
        response: replies(
          Type.Object({
            folders: Type.Array(
              Type.Object({ path: Type.String(), lastImportedAt: DateTime(), photoCount: Type.Integer() }),
              { description: "The 8 most recently imported from, leaving out those last read as part of a set" },
            ),
            sets: Type.Array(Type.Object({ paths: Type.Array(Type.String()), lastImportedAt: DateTime() }), {
              description: `The ${SETS_KEPT} most recent sets of folders read into one import`,
            }),
          }),
        ),
      },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(404).send({ error: "Not found" });
      const res = await pool.query<{ path: string; last_imported_at: Date; photo_count: number }>(
        `SELECT path, last_imported_at, photo_count FROM import_source_folders f
          WHERE user_id = $1
            AND NOT EXISTS (SELECT 1 FROM import_source_folder_sets s
                             WHERE s.user_id = f.user_id AND f.path = ANY(s.paths)
                               AND s.last_imported_at >= f.last_imported_at)
          ORDER BY last_imported_at DESC LIMIT 8`,
        [request.user!.id],
      );
      const sets = await pool.query<{ paths: string[]; last_imported_at: Date }>(
        `SELECT paths, last_imported_at FROM import_source_folder_sets
          WHERE user_id = $1 ORDER BY last_imported_at DESC LIMIT ${SETS_KEPT}`,
        [request.user!.id],
      );
      return {
        folders: res.rows.map((r) => ({
          path: r.path,
          lastImportedAt: r.last_imported_at.toISOString(),
          photoCount: r.photo_count,
        })),
        sets: sets.rows.map((r) => ({ paths: r.paths, lastImportedAt: r.last_imported_at.toISOString() })),
      };
    },
  );

  // Several folders read into one import, remembered as one Recent folders entry.
  app.post(
    "/uploads/source-folders/sets",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            paths: Type.Array(Type.String({ minLength: 1, maxLength: 4096 }), { minItems: 2, maxItems: 100 }),
          },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(404).send({ error: "Not found" });
      const paths = [...new Set(request.body.paths)];
      if (paths.some((p) => !path.isAbsolute(p))) return reply.code(400).send({ error: "Pick folders" });
      if (paths.length < 2) return { ok: true };
      const userId = request.user!.id;
      await pool.query(
        `INSERT INTO import_source_folder_sets (user_id, key, paths) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, key) DO UPDATE SET paths = EXCLUDED.paths, last_imported_at = now()`,
        [userId, [...paths].sort().join("\n"), paths],
      );
      await pool.query(
        `DELETE FROM import_source_folder_sets WHERE user_id = $1 AND key NOT IN
           (SELECT key FROM import_source_folder_sets WHERE user_id = $1 ORDER BY last_imported_at DESC LIMIT ${SETS_KEPT})`,
        [userId],
      );
      return { ok: true };
    },
  );

  // Stat-only: no file is read, so it's cheap enough to run each time the Import page opens.
  app.post(
    "/uploads/source-folders/new-count",
    {
      preValidation: requireAuth,
      schema: {
        body: PathBody,
        response: replies(
          Type.Object({
            available: Type.Boolean({ description: "false when the folder is gone or its drive unplugged" }),
            newCount: Type.Integer(),
          }),
        ),
      },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(404).send({ error: "Not found" });
      const folder = assertAllowedPath(request.body.path);
      if (!(await isDirectory(folder))) return { available: false, newCount: 0 };
      const files = await lookAtFolder(request.user!.id, folder, { hash: false });
      return { available: true, newCount: files.filter((f) => f.status === "new").length };
    },
  );

  app.post(
    "/uploads/source-folders/scan",
    {
      preValidation: requireAuth,
      schema: { body: PathBody, response: replies(Type.Object({ files: Type.Array(FolderFile) })) },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(404).send({ error: "Not found" });
      if (!(await isDirectory(request.body.path)))
        return reply.code(400).send({ error: "That folder isn't there any more" });
      const folder = assertAllowedPath(request.body.path);
      return { files: await lookAtFolder(request.user!.id, folder, { hash: true }) };
    },
  );

  // The desktop shell's Choose files dialog reports what the user picked (pickedFiles.ts). Hidden
  // from pages: without the shell's secret it isn't there.
  app.post(
    "/uploads/picked-files",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          { paths: Type.Array(Type.String({ minLength: 1 }), { maxItems: MAX_PICKED }) },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE || !isShellRequest(request.headers)) return reply.code(404).send({ error: "Not found" });
      rememberPicked(request.body.paths);
      return { ok: true };
    },
  );

  // The file itself, for the import screen to queue like a picked one. Only inside a folder the
  // user imported from, or picked in the desktop's Choose files dialog.
  app.get(
    "/uploads/source-folders/file",
    {
      preValidation: requireAuth,
      schema: { querystring: Type.Object({ path: Type.String({ minLength: 1 }) }, { additionalProperties: false }) },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(404).send({ error: "Not found" });
      const file = request.query.path;
      if (!(await isAllowedSource(request.user!.id, file)))
        return reply.code(403).send({ error: "Not a photo in a folder you imported from" });
      return reply.type("application/octet-stream").send(createReadStream(file));
    },
  );

  // A picture of the same files, so thousands show without reading them whole: the camera's own
  // preview inside a RAW or HEIC, else the photo shrunk while it's decoded. Small for the pick grid
  // and the import's list, large for its full view and compare.
  app.get(
    "/uploads/source-folders/thumb",
    {
      preValidation: requireAuth,
      schema: {
        querystring: Type.Object(
          {
            path: Type.String({ minLength: 1 }),
            size: Type.Optional(Type.Enum(["small", "large"])),
            // A cache-buster ProgressiveImg adds when it tries a failed picture again.
            retry: Type.Optional(Type.String()),
          },
          { additionalProperties: false },
        ),
        response: replies(
          Type.Unsafe<Buffer>({ type: "string", format: "binary", description: "A JPEG, 360 or 2048 px across" }),
        ),
      },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(404).send({ error: "Not found" });
      const file = request.query.path;
      if (!(await isAllowedSource(request.user!.id, file)))
        return reply.code(403).send({ error: "Not a photo in a folder you imported from" });
      const px = request.query.size === "large" ? LARGE_PX : THUMB_PX;
      const embedded = DECODES_DIRECTLY.test(file) ? null : await extractEmbeddedPreview(file).catch(() => null);
      // libvips can't open a Windows path past 260 characters; Node can, so it reads that file.
      const longPath = process.platform === "win32" && file.length >= 260;
      const input = embedded ?? (longPath ? await readFile(file).catch(() => null) : file);
      if (!input) return reply.code(404).send({ error: "No preview for that file" });
      const jpeg = await sharp(input, { ...originalSharpOptions(), failOn: "none" })
        .rotate()
        .resize(px, px, { fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 75 })
        .toBuffer()
        .catch(() => null);
      if (!jpeg) return reply.code(404).send({ error: "No preview for that file" });
      return reply.type("image/jpeg").header("cache-control", "private, max-age=3600").send(jpeg);
    },
  );

  // The same files ready to check and import as if uploaded: copied on this computer, so a
  // folder of 45 MP RAWs never passes through the page.
  app.post(
    "/uploads/source-folders/stage",
    {
      preValidation: requireAuth,
      schema: { body: PathBody, response: replies(Type.Object({ uploadId: Type.String() })) },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(404).send({ error: "Not found" });
      const file = request.body.path;
      if (!(await isAllowedSource(request.user!.id, file)))
        return reply.code(403).send({ error: "Not a photo in a folder you imported from" });
      // Only a vanished file is a 404; a full disk goes on to the 507 handler.
      const uploadId = await stageLocalFile(request.user!.id, file, path.basename(file)).catch((err) => {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      });
      if (!uploadId) return reply.code(404).send({ error: "That file isn't there any more" });
      return { uploadId };
    },
  );

  // "Clear out the ones already in Lifer": files in a folder imported from whose exact bytes the
  // library holds, checked again here, go to the system Trash. dryRun only counts them.
  app.post(
    "/uploads/source-folders/clear",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            paths: Type.Array(Type.String({ minLength: 1 }), { maxItems: MAX_BATCH }),
            dryRun: Type.Optional(Type.Boolean()),
          },
          { additionalProperties: false },
        ),
        response: replies(
          Type.Object({
            cleared: Type.Integer(),
            sidecars: Type.Integer({ description: "XMP sidecars that went (or would go) with them" }),
            trashed: Type.Array(Type.String(), { description: "Every file sent to the Trash, sidecars included" }),
            kept: Type.Array(Type.Object({ path: Type.String(), reason: TrashReason })),
          }),
        ),
      },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(404).send({ error: "Not found" });
      return clearKnownSources(request.user!.id, request.body.paths, request.body.dryRun === true);
    },
  );
}
