// What a paired phone needs to suggest species offline: the image model the hub's own suggestions
// run on (its int8 CPU file, so the phone's vectors land in the same space) and the bundled
// animal detector that crops the query. Every route takes the "sync" scope or a device key ("companion").
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { pool } from "@lifer/core/db.js";
import { EMBED_PIPELINE_VERSION } from "@lifer/shared";
import { suggestionVectorKind } from "@lifer/core/species/embeddings.js";
import { clipModel } from "@lifer/core/species/clipModel.js";
import { idModel } from "@lifer/core/species/idModel.js";
import { BASIC_DETECTOR_MODEL_PATH } from "@lifer/core/species/inference.js";
import { expectedModelSha256, YOLO_MODEL_SHA256 } from "@lifer/core/species/modelChecksums.js";
import { ID_SPACE } from "@lifer/core/species/vectorSpaces.js";
import { requireScope } from "../auth/session.js";
import { statFile } from "../lib/cachedFile.js";
import { Nullable, Open, replies, withSchemas } from "../lib/schema.js";
import { sendRangeableFile } from "../photos/routes.js";
import { sha256Of, VECTOR_DIMENSION } from "./searchModel.js";

const scope = requireScope("sync", ["companion"]);
const INPUT_SIZE = 224;

type FileName = "encoder" | "detector";
interface ModelFile {
  path: string;
  /** Known for the default download URLs and the bundled detector; else hashed once from the file. */
  sha256: string | null;
}

/** The active suggestion model's files, or null when suggestions have no model yet. */
async function activeFiles() {
  const active = await suggestionVectorKind(pool);
  if (!active) return null;
  const model = active.space === ID_SPACE ? idModel : clipModel;
  const files: Record<FileName, ModelFile> = {
    encoder: { path: model.path, sha256: expectedModelSha256(model.url) },
    // Always the bundled detector: the phone can't run MegaDetector, even when the hub does.
    detector: { path: BASIC_DETECTOR_MODEL_PATH, sha256: YOLO_MODEL_SHA256 },
  };
  return { space: active.space, kind: active.space === ID_SPACE ? ("id" as const) : ("clip" as const), files };
}

const hashOf = async (f: ModelFile, st: { size: number; mtimeMs: number }) =>
  f.sha256 ?? sha256Of(f.path, `${f.path}:${st.size}:${st.mtimeMs}`);

const Manifest = Open({
  available: Type.Boolean({ description: "False until the hub has a suggestion model" }),
  space: Nullable(Type.Enum(["id", "clip"])),
  modelVersion: Nullable(Type.String({ description: "Changes when the hub switches or updates its model" })),
  pipelineVersion: Type.Integer({ description: "Changes when preprocessing changes" }),
  dimension: Type.Integer(),
  inputSize: Type.Integer(),
  files: Type.Array(
    Open({
      name: Type.String(),
      size: Type.Integer(),
      sha256: Type.String(),
      url: Type.String({ description: "Path to fetch it from; supports Range" }),
    }),
  ),
});

export async function imageModelRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.get("/companion/v1/model/image", { preValidation: scope, schema: { response: replies(Manifest) } }, async () => {
    const active = await activeFiles();
    const files = [];
    for (const name of ["encoder", "detector"] as const) {
      const f = active?.files[name];
      const st = f ? await statFile(f.path) : null;
      if (!f || !st) continue;
      files.push({ name, size: st.size, sha256: await hashOf(f, st), url: `/api/companion/v1/model/image/${name}` });
    }
    return {
      available: files.length === 2,
      space: active?.kind ?? null,
      modelVersion: active?.space.modelVersion ?? null,
      pipelineVersion: EMBED_PIPELINE_VERSION,
      dimension: VECTOR_DIMENSION,
      inputSize: INPUT_SIZE,
      files,
    };
  });

  app.get(
    "/companion/v1/model/image/:id",
    { preValidation: scope, schema: { params: Type.Object({ id: Type.String({ pattern: "^[a-z-]{1,32}$" }) }) } },
    async (request, reply) => {
      const active = await activeFiles();
      const name = request.params.id;
      const f = active && Object.hasOwn(active.files, name) ? active.files[name as FileName] : null;
      const st = f ? await statFile(f.path) : null;
      if (!f || !st) return reply.code(404).send({ error: "That model file isn't on this computer" });
      reply.header("X-Content-SHA256", await hashOf(f, st));
      return sendRangeableFile(request, reply, f.path, st, "application/octet-stream");
    },
  );
}
