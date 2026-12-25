// Every import running in the background in one list (importJobs.ts): the Import page's folders,
// library imports and watched folders, each with its progress, Pause, Resume and Cancel.
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { SINGLE_USER_MODE } from "@lifer/core/config.js";
import { pool } from "@lifer/core/db.js";
import { assertAllowedPath, isDirectory } from "@lifer/core/lib/allowedPaths.js";
import { requireAuth } from "../auth/session.js";
import { IdParams, Nullable, Ok, replies, withSchemas } from "../lib/schema.js";
import {
  focusOn,
  folderProgress,
  folderRun,
  forgetFiles,
  pauseFolderJob,
  removeFolderJob,
  resumeFolderJob,
  startFolderJob,
  type ImportJobState,
} from "./importJobs.js";
import { controlLibraryJob, libraryJobProgress } from "../library/routes.js";

const STATES = ["scanning", "copying", "running", "paused", "offline", "done", "failed"] as const;
const PAGE = 5000;

const ImportJob = Type.Object({
  id: Type.String(),
  kind: Type.Enum(["folder", "library", "watched"], {
    description: "An Import page folder, a library import, or a watched folder's run",
  }),
  paths: Type.Array(Type.String()),
  state: Type.Enum([...STATES], {
    description:
      "scanning: its photos are being found; copying: an app's folder is copied into the library first (processed and total count bytes); offline: its drive is gone, it carries on once back",
  }),
  found: Type.Integer({ description: "Photos found so far" }),
  processed: Type.Integer(),
  total: Type.Integer(),
  error: Nullable(Type.String()),
  scope: Nullable(
    Type.String({
      description: "Where on the page an Import page folder was started (a trip, an album, the Import page)",
    }),
  ),
});

const Inspection = Nullable(
  Type.Object(
    {},
    {
      additionalProperties: true,
      description: "What POST /uploads/inspect answers for it, less the preview, plus the region it ranked for",
    },
  ),
);
const JobFile = Type.Object({
  idx: Type.Integer(),
  path: Type.String(),
  name: Type.String(),
  size: Type.Number(),
  mtimeMs: Type.Number(),
  fingerprint: Nullable(Type.String()),
  status: Type.Enum(["new", "imported", "skipped"]),
  match: Nullable(Type.Object({}, { additionalProperties: true })),
  edited: Type.Boolean(),
  wanted: Type.Boolean({ description: "Checked by the job; false for files the page picks from first" }),
  quick: Inspection,
  result: Inspection,
});

type Row = {
  id: string;
  kind: "folder" | "library" | "watched";
  paths: string[];
  state: ImportJobState;
  found: number;
  error: string | null;
  scope: string | null;
};

export async function importJobsRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  const own = async (userId: string, id: string) =>
    (
      await pool.query<Row>(
        `SELECT id, kind, paths, state, found, error, params->>'scope' AS scope FROM import_jobs
          WHERE id = $1 AND user_id = $2`,
        [id, userId],
      )
    ).rows[0] ?? null;

  app.get(
    "/imports/jobs",
    {
      preValidation: requireAuth,
      schema: { response: replies(Type.Object({ jobs: Type.Array(ImportJob, { description: "Oldest first" }) })) },
    },
    async (request) => {
      const userId = request.user!.id;
      const { rows } = await pool.query<Row>(
        `SELECT id, kind, paths, state, found, error, params->>'scope' AS scope FROM import_jobs
          WHERE user_id = $1 ORDER BY created_at, id`,
        [userId],
      );
      return {
        jobs: rows.map((r) => {
          const base = { id: r.id, kind: r.kind, paths: r.paths, error: r.error, scope: r.scope };
          if (r.kind === "folder") {
            const run = folderRun(userId, r.id);
            return {
              ...base,
              ...(run ? folderProgress(run) : { state: r.state, found: r.found, processed: 0, total: 0 }),
            };
          }
          const live = libraryJobProgress(r.id);
          const state: ImportJobState | "copying" = !live?.running
            ? r.state
            : live.paused
              ? "paused"
              : live.copying
                ? "copying"
                : live.listing
                  ? "scanning"
                  : "running";
          return {
            ...base,
            state,
            found: live?.found ?? 0,
            processed: (state === "copying" ? live?.copied : live?.processed) ?? 0,
            total: (state === "copying" ? live?.copyTotal : live?.total) ?? 0,
          };
        }),
      };
    },
  );

  // Desktop: the local API reads the folder where it is.
  app.post(
    "/imports/jobs/folder",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            path: Type.String({ minLength: 1, maxLength: 4096, description: "A folder on this computer" }),
            regionId: Type.Optional(Nullable(Type.String({ description: "The region its photos are matched for" }))),
            pickFirst: Type.Optional(
              Type.Boolean({ description: "Only list its files: the page picks which to check" }),
            ),
            scope: Type.Optional(Type.String({ maxLength: 200, description: "Where on the page it was started" })),
          },
          { additionalProperties: false },
        ),
        response: replies(Type.Object({ id: Type.String() })),
      },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(404).send({ error: "Not found" });
      if (!path.isAbsolute(request.body.path)) return reply.code(400).send({ error: "Pick a folder" });
      const folder = assertAllowedPath(request.body.path);
      if (!(await isDirectory(folder))) return reply.code(400).send({ error: "That folder isn't there any more" });
      const id = await startFolderJob(request.user!.id, folder, {
        regionId: request.body.regionId ?? null,
        wanted: !request.body.pickFirst,
        scope: request.body.scope ?? null,
      });
      return { id };
    },
  );

  // A folder's files and their checks, changed since `after` (a version from an earlier answer), so
  // the review list rebuilds after a reload and then takes only what's new.
  app.get(
    "/imports/jobs/:id/files",
    {
      preValidation: requireAuth,
      schema: {
        params: IdParams,
        querystring: Type.Object(
          { after: Type.Optional(Type.String({ pattern: "^[0-9]+$" })) },
          { additionalProperties: false },
        ),
        response: replies(
          Type.Object({
            files: Type.Array(JobFile, { description: `Up to ${PAGE.toLocaleString("en")}; ask again from version` }),
            version: Type.String({ description: "Pass as after for the next answer" }),
            more: Type.Boolean(),
            gone: Type.Boolean({ description: "Cancelled or cleared: the page lets its rows go" }),
          }),
        ),
      },
    },
    async (request) => {
      const job = await own(request.user!.id, request.params.id);
      // Cancelled from elsewhere while the page reads it: an answer, not an error.
      if (!job || job.kind !== "folder")
        return { files: [], version: request.query.after ?? "0", more: false, gone: true };
      const after = request.query.after ?? "0";
      const { rows } = await pool.query<{
        idx: number;
        path: string;
        name: string;
        size: string;
        mtime_ms: number;
        fingerprint: string | null;
        status: "new" | "imported" | "skipped";
        match: Record<string, unknown> | null;
        edited: boolean;
        wanted: boolean;
        quick: Record<string, unknown> | null;
        result: Record<string, unknown> | null;
        version: string;
      }>(
        `SELECT idx, path, name, size, mtime_ms, fingerprint, status, match, edited, wanted, quick, result, version
           FROM import_job_files WHERE job_id = $1 AND version > $2::bigint ORDER BY version LIMIT ${PAGE + 1}`,
        [job.id, after],
      );
      const page = rows.slice(0, PAGE);
      return {
        files: page.map((r) => ({
          idx: r.idx,
          path: r.path,
          name: r.name,
          size: Number(r.size),
          mtimeMs: r.mtime_ms,
          fingerprint: r.fingerprint,
          status: r.status,
          match: r.match,
          edited: r.edited,
          wanted: r.wanted,
          quick: r.quick,
          result: r.result,
        })),
        version: page.at(-1)?.version ?? after,
        more: rows.length > PAGE,
        gone: false,
      };
    },
  );

  for (const action of ["pause", "resume"] as const)
    app.post(
      `/imports/jobs/:id/${action}`,
      { preValidation: requireAuth, schema: { params: IdParams, response: replies(Ok) } },
      async (request, reply) => {
        const userId = request.user!.id;
        const job = await own(userId, request.params.id);
        if (!job) return reply.code(404).send({ error: "That import is gone" });
        const run = folderRun(userId, job.id);
        if (run) await (action === "pause" ? pauseFolderJob(run) : resumeFolderJob(run));
        else if (job.kind !== "folder" && !(await controlLibraryJob(job.id, action)))
          return reply.code(409).send({ error: "That import isn't running" });
        return { ok: true };
      },
    );

  // Cancel, or clear a finished one. Photos already imported stay; the others carry on.
  app.delete(
    "/imports/jobs/:id",
    { preValidation: requireAuth, schema: { params: IdParams, response: replies(Ok) } },
    async (request, reply) => {
      const userId = request.user!.id;
      const job = await own(userId, request.params.id);
      if (!job) return { ok: true };
      const run = folderRun(userId, job.id);
      if (run) await removeFolderJob(run);
      else if (job.kind === "folder" || !(await controlLibraryJob(job.id, "cancel")))
        await pool.query(`DELETE FROM import_jobs WHERE id = $1`, [job.id]);
      return reply.send({ ok: true });
    },
  );

  // Files the page imported or removed: a reload doesn't bring them back.
  app.post(
    "/imports/jobs/:id/forget",
    {
      preValidation: requireAuth,
      schema: {
        params: IdParams,
        body: Type.Object(
          { idx: Type.Array(Type.Integer({ minimum: 0 }), { maxItems: 60_000 }) },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request) => {
      const run = folderRun(request.user!.id, request.params.id);
      if (run) await forgetFiles(run, request.body.idx);
      return { ok: true };
    },
  );

  // What's on the person's screen, checked first, and the region the page matches for.
  app.post(
    "/imports/jobs/focus",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            paths: Type.Array(Type.String({ maxLength: 4096 }), { maxItems: 200 }),
            regionId: Type.Optional(Nullable(Type.String())),
          },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request) => {
      await focusOn(request.user!.id, request.body.paths, request.body.regionId);
      return { ok: true };
    },
  );
}
