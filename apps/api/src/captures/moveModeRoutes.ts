// Move to another mode (moveMode.ts): the move, its Undo, and the status of a big one.
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { MODES } from "@lifer/shared";
import { requireScope } from "../auth/session.js";
import { Nullable, Uuid, jobStatusFields, replies, withSchemas } from "../lib/schema.js";
import {
  MOVE_MAX,
  MoveModeError,
  SYNC_MOVE_MAX,
  modeMoveJob,
  modeMoveJobOwner,
  moveToMode,
  startModeMoveJob,
  undoModeMove,
} from "./moveMode.js";

const Moved = Type.Object({
  moved: Type.Integer({ description: "Photos moved, versions included; 0 when it runs in the background" }),
  undoToken: Nullable(Uuid({ description: "Undoes this move once, for an hour; null when nothing moved" })),
});

export async function moveModeRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  // Each photo moves with its whole version group. Into Wildlife every photo takes `speciesId`, or
  // without one the species it had before it left Wildlife (a photo that never had one is refused).
  app.post(
    "/captures/move-mode",
    {
      preValidation: requireScope("photos.write"),
      schema: {
        body: Type.Object(
          {
            captureIds: Type.Array(Uuid(), { minItems: 1, maxItems: MOVE_MAX }),
            mode: Type.Enum([...MODES]),
            speciesId: Type.Optional(Uuid({ description: "Into Wildlife only" })),
          },
          { additionalProperties: false },
        ),
        response: replies(
          Type.Object({
            ...Moved.properties,
            background: Type.Boolean({ description: "More than 5,000 photos: follow GET /captures/move-mode/status" }),
          }),
        ),
      },
    },
    async (request, reply) => {
      const { captureIds, mode, speciesId } = request.body;
      const userId = request.user!.id;
      if (speciesId && mode !== "wildlife")
        return reply.code(400).send({ error: "Only Wildlife photos have a species", code: "species_outside_wildlife" });
      if (modeMoveJob.status.running) return reply.code(409).send({ error: "Photos are already moving" });
      if (captureIds.length > SYNC_MOVE_MAX) {
        if (!startModeMoveJob(userId, captureIds, mode, speciesId ?? null))
          return reply.code(409).send({ error: "Photos are already moving" });
        return { moved: 0, undoToken: null, background: true };
      }
      try {
        return { ...(await moveToMode(userId, captureIds, mode, speciesId ?? null)), background: false };
      } catch (err) {
        if (err instanceof MoveModeError) return reply.code(400).send({ error: err.message, code: err.code });
        throw err;
      }
    },
  );

  app.post(
    "/captures/move-mode/undo",
    {
      preValidation: requireScope("photos.write"),
      schema: {
        body: Type.Object({ undoToken: Uuid() }, { additionalProperties: false }),
        response: replies(Type.Object({ restored: Type.Integer() })),
      },
    },
    async (request, reply) => {
      const restored = await undoModeMove(request.user!.id, request.body.undoToken);
      if (restored === null) return reply.code(404).send({ error: "That move can't be undone any more" });
      return { restored };
    },
  );

  app.get(
    "/captures/move-mode/status",
    {
      preValidation: requireScope("photos.write"),
      schema: { response: replies(Type.Object(jobStatusFields(Moved))) },
    },
    async (request) => {
      const s = modeMoveJob.status;
      // Someone else's run on a shared server shows as idle.
      if (modeMoveJobOwner() === request.user!.id) return s;
      return { ...s, running: false, processed: null, total: null, result: null, error: null };
    },
  );
}
