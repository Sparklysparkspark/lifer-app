// Review's "Possibly vehicles": start, follow and cancel the library scan, list what it found and
// the set-aside photos the wildlife check thought were vehicles, and hide the ones that aren't.
// Every route is 404 unless the account has Vehicles on.
import type { FastifyInstance } from "fastify";
import { Type, type Static } from "typebox";
import { pool } from "@lifer/core/db.js";
import { SYNC_MOVE_MAX } from "../captures/moveMode.js";
import { requireAuth } from "../auth/session.js";
import { STILL_SET_ASIDE } from "../library/setAside.js";
import { capturesFor, userModes } from "../lib/modes.js";
import { Nullable, Ok, Uuid, replies, withSchemas } from "../lib/schema.js";
import { VehicleKind } from "../settings/responses.js";
import { cancelVehicleScan, startVehicleScan, vehicleScanStatus } from "./findInLibrary.js";

// Listed at most this many at once: one Move, without a background file move.
const LIST_MAX = SYNC_MOVE_MAX;
// What "Add as Vehicle photos" takes at once.
const SET_ASIDE_MAX = 500;
// The wildlife check's looks_like readings that are vehicles, by the kind that covers them.
const SET_ASIDE_LOOKS = { car: ["a car", "a bus", "a truck"], boat: ["a boat"] } as const;

const Candidate = Type.Object({
  captureId: Uuid(),
  photoId: Nullable(Uuid()),
  width: Nullable(Type.Integer()),
  height: Nullable(Type.Integer()),
  kind: Nullable(Type.Enum(["image", "video", "audio"])),
  takenAt: Nullable(Type.String()),
  vehicleKind: VehicleKind,
});

export async function vehicleFindRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  // After requireAuth: Vehicles off means the section isn't there.
  fastify.addHook("preHandler", async (request, reply) => {
    if (request.user && !(await userModes(request.user.id)).includes("vehicles"))
      return reply.code(404).send({ error: "Not found" });
  });

  app.get(
    "/vehicles/find",
    {
      preValidation: requireAuth,
      schema: {
        response: replies(
          Type.Object({
            scan: Type.Object({
              running: Type.Boolean(),
              processed: Type.Integer(),
              total: Type.Integer(),
              scannedAt: Nullable(Type.String({ description: "When the last scan finished; null if none has" })),
              error: Nullable(Type.String()),
            }),
            total: Type.Integer({ description: "General photos that look like vehicles" }),
            items: Type.Array(Candidate, { description: `The likeliest first, at most ${LIST_MAX}` }),
            setAside: Type.Object({
              total: Type.Integer({ description: "Set-aside photos the wildlife check called a vehicle" }),
              ids: Type.Array(Uuid(), { description: `At most ${SET_ASIDE_MAX}, for Add as Vehicle photos` }),
            }),
          }),
        ),
      },
    },
    async (request) => {
      const userId = request.user!.id;
      const kinds = (await pool.query<{ k: string[] }>(`SELECT vehicle_kinds AS k FROM users WHERE id = $1`, [userId]))
        .rows[0].k;
      const looks = kinds.flatMap((k) => SET_ASIDE_LOOKS[k as keyof typeof SET_ASIDE_LOOKS] ?? []);
      const [found, setAside, scan] = await Promise.all([
        pool.query<Static<typeof Candidate> & { total: number }>(
          `SELECT c.id AS "captureId", c.current_photo_id AS "photoId", p.width, p.height, p.kind,
                  to_char(c.taken_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "takenAt",
                  r.kind AS "vehicleKind", count(*) OVER ()::int AS total
             FROM vehicle_scan_results r
             JOIN ${capturesFor(["general"])} c ON c.id = r.capture_id
             LEFT JOIN photos p ON p.id = c.current_photo_id
            WHERE r.user_id = $1 AND r.kind = ANY($2) AND NOT r.dismissed
            ORDER BY r.share DESC, c.id LIMIT ${LIST_MAX}`,
          [userId, kinds],
        ),
        pool.query<{ id: string; total: number }>(
          `SELECT f.id, count(*) OVER ()::int AS total FROM set_aside_files f
            WHERE ${STILL_SET_ASIDE} AND f.status IN ('not_wildlife', 'maybe_wildlife')
              AND f.import_batch_id IS NULL AND f.looks_like = ANY($2)
            ORDER BY f.path LIMIT ${SET_ASIDE_MAX}`,
          [userId, looks],
        ),
        vehicleScanStatus(userId),
      ]);
      return {
        scan,
        total: found.rows[0]?.total ?? 0,
        items: found.rows.map(({ total: _, ...row }) => row),
        setAside: { total: setAside.rows[0]?.total ?? 0, ids: setAside.rows.map((r) => r.id) },
      };
    },
  );

  app.post(
    "/vehicles/find",
    { preValidation: requireAuth, schema: { response: replies(Ok, 202) } },
    async (request, reply) => {
      if (!(await startVehicleScan(request.user!.id)))
        return reply.code(409).send({ error: "Already looking for vehicle photos" });
      return reply.code(202).send({ ok: true });
    },
  );

  app.post(
    "/vehicles/find/cancel",
    { preValidation: requireAuth, schema: { response: replies(Ok) } },
    async (request) => ({
      ok: await cancelVehicleScan(request.user!.id),
    }),
  );

  // "Not vehicles": not offered again.
  app.post(
    "/vehicles/find/dismiss",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object({ captureIds: Type.Array(Uuid(), { minItems: 1, maxItems: LIST_MAX }) }),
        response: replies(Ok),
      },
    },
    async (request) => {
      await pool.query(`UPDATE vehicle_scan_results SET dismissed = true WHERE user_id = $1 AND capture_id = ANY($2)`, [
        request.user!.id,
        request.body.captureIds,
      ]);
      return { ok: true };
    },
  );
}
