// Settings > Modes: which modes the account has on. Turning a mode off deletes nothing: its photos,
// filing rules and trips stay, out of sight until it's on again.
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { pool } from "@lifer/core/db.js";
import { log } from "@lifer/core/lib/log.js";
import { SINGLE_USER_MODE } from "@lifer/core/config.js";
import { requireAuth } from "../auth/session.js";
import { appBuild } from "../lib/appBuild.js";
import { forgetModes, userModes } from "../lib/modes.js";
import { catalogLoadProgress } from "../species/catalogSeedUpdate.js";
import { startWildlifeWork, wildlifeLoad } from "../lib/wildlifeWork.js";
import { jobStatusFields, LoadProgress, Nullable, Open, replies, withSchemas } from "../lib/schema.js";

// The modes this build has pages for; MOD-6 and Sports add theirs.
const BUILT_MODES = ["wildlife", "general"] as const;

// Lifer has no Modes page, except on a server account that already has another mode (synced from Beaver).
async function modesAvailable(request: FastifyRequest): Promise<boolean> {
  if (appBuild() !== "lifer") return true;
  return !SINGLE_USER_MODE && (await userModes(request.user!.id)).some((m) => m !== "wildlife");
}

const NOT_HERE = { error: "Modes aren't available here" };

export async function modesRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.put(
    "/settings/modes",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          { modes: Type.Array(Type.Enum([...BUILT_MODES]), { minItems: 1, uniqueItems: true }) },
          { additionalProperties: false },
        ),
        response: replies(Type.Object({ modes: Type.Array(Type.Enum([...BUILT_MODES])) })),
      },
    },
    async (request, reply) => {
      if (!(await modesAvailable(request))) return reply.code(404).send(NOT_HERE);
      const { modes } = request.body;
      await pool.query(`UPDATE users SET modes = $2, modes_changed_at = now() WHERE id = $1`, [
        request.user!.id,
        modes,
      ]);
      forgetModes();
      // A no-op when Wildlife's work already runs in this process.
      if (modes.includes("wildlife")) startWildlifeWork(log);
      return { modes };
    },
  );

  // Turning Wildlife on: the species catalog load's progress, for the Modes page.
  app.get(
    "/settings/modes/wildlife/status",
    {
      preValidation: requireAuth,
      schema: {
        response: replies(Open({ ...jobStatusFields(Type.Unknown()), catalogProgress: Nullable(LoadProgress) })),
      },
    },
    async (request, reply) => {
      if (!(await modesAvailable(request))) return reply.code(404).send(NOT_HERE);
      // The load returns nothing, so `result` is unset; the schema wants null.
      return {
        ...wildlifeLoad.status,
        result: wildlifeLoad.status.result ?? null,
        catalogProgress: catalogLoadProgress(),
      };
    },
  );
}
