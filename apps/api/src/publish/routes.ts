// Settings > Publish: destinations, their rules, and their runs. Signed-in session only, like album
// export: these write files and send photos out. Where Publish isn't offered (the Lifer build with
// Wildlife only) every route answers 404.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { DESTINATION_KINDS, MODES, type PublishRule } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";
import { requireAuth } from "../auth/session.js";
import {
  IdParams,
  Nullable,
  Flag,
  Ok,
  Open,
  Uuid,
  jobStatusFields,
  notFoundOnInvalidId,
  replies,
  withSchemas,
} from "../lib/schema.js";
import { publishAvailable } from "../lib/appBuild.js";
import { userModes } from "../lib/modes.js";
import { MAX_NAME_LENGTH } from "../lib/defaultName.js";
import { checkExportFolder } from "../albums/export.js";
import { loadLink } from "../integrations/immich/sync.js";
import { applePhotosAvailable } from "../integrations/applePhotos/routes.js";
import { listDestinations, loadDestination, type PublishDestination } from "./destination.js";
import { freeKeptCopies, keptCopiesBytes } from "./applePhotos.js";
import { dropPublishJob, publishJob, requestPublish } from "./run.js";

async function available(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!publishAvailable(await userModes(request.user!.id)))
    await reply.code(404).send({ error: "Publish isn't available here", code: "publish_unavailable" });
}
const guard = { preValidation: [requireAuth, available] };
const byId = { ...guard, config: notFoundOnInvalidId("Destination not found") };

const Counts = Type.Object({
  toSend: Type.Integer(),
  alreadyThere: Type.Integer(),
  noEdit: Type.Integer({ description: "Moments with only a RAW file, which aren't sent" }),
  sensitive: Type.Integer({ description: "Sent without their location" }),
  waiting: Type.Integer({ description: "On a drive that isn't connected" }),
  sent: Type.Integer(),
  failed: Type.Integer(),
});

const Rule = Type.Object(
  {
    modes: Nullable(
      Type.Array(Type.Enum([...MODES]), { uniqueItems: true, description: "Null: every mode that's on" }),
    ),
    albumIds: Type.Array(Uuid(), { maxItems: 5000, description: "Empty: no album filter" }),
    minRating: Nullable(Type.Integer({ minimum: 1, maximum: 5 })),
  },
  { additionalProperties: false },
);

const Layout = Type.Enum(["library", "flat"], {
  description: "library: the moment's filing folder; flat: one folder",
});

const Destination = Type.Object({
  id: Type.String(),
  kind: Type.Enum([...DESTINATION_KINDS]),
  name: Type.String(),
  config: Type.Object({
    path: Type.Optional(Type.String()),
    layout: Type.Optional(Layout),
    albums: Type.Optional(Type.Boolean()),
  }),
  rule: Rule,
  hideSensitive: Type.Boolean(),
  retireReplaced: Type.Boolean(),
  paused: Type.Boolean(),
  confirmedAt: Nullable(Type.String({ description: "ISO 8601; null until the first preview is accepted" })),
  lastRunAt: Nullable(Type.String({ description: "ISO 8601" })),
  lastState: Type.Enum(["idle", "sent", "waiting", "failed"]),
  lastReason: Nullable(Type.String()),
  lastCounts: Nullable(Counts),
  running: Type.Boolean(),
  keptBytes: Nullable(
    Type.Integer({ description: "applePhotos: space the copies Photos imported take in the app's data folder" }),
  ),
});

const Name = Type.String({ minLength: 1, maxLength: MAX_NAME_LENGTH });

const Started = Type.Object({
  started: Type.Boolean({ description: "False when a run is going; this one follows it" }),
});

const Status = Open({
  ...jobStatusFields(
    Type.Object({
      state: Type.Enum(["idle", "sent", "waiting", "failed"]),
      reason: Nullable(Type.String()),
      counts: Counts,
    }),
  ),
  destinationId: Nullable(Type.String()),
  dryRun: Type.Boolean(),
  counts: Counts,
});

const toJson = async (d: PublishDestination) => ({
  id: d.id,
  kind: d.kind,
  name: d.name,
  config: d.config,
  rule: d.rule,
  hideSensitive: d.hideSensitive,
  retireReplaced: d.retireReplaced,
  paused: d.paused,
  confirmedAt: d.confirmedAt?.toISOString() ?? null,
  lastRunAt: d.lastRunAt?.toISOString() ?? null,
  lastState: d.lastState,
  lastReason: d.lastReason,
  lastCounts: d.lastCounts,
  running: publishJob(d.id).status.running,
  keptBytes: d.kind === "applePhotos" ? await keptCopiesBytes(d.id) : null,
});

/** Whether `next` can take in photos `prev` didn't, so the user previews it again first. */
export function widens(prev: PublishRule, next: PublishRule): boolean {
  const more = <T>(a: T[], b: T[]) => b.some((x) => !a.includes(x));
  if (prev.modes != null && (next.modes == null || more(prev.modes, next.modes))) return true;
  if (prev.albumIds.length > 0 && (next.albumIds.length === 0 || more(prev.albumIds, next.albumIds))) return true;
  return prev.minRating != null && (next.minRating == null || next.minRating < prev.minRating);
}

export async function publishRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  async function owned(request: Pick<FastifyRequest, "user"> & { params: { id: string } }, reply: FastifyReply) {
    const dest = await loadDestination(request.params.id, request.user!.id);
    if (!dest) void reply.code(404).send({ error: "Destination not found" });
    return dest;
  }

  app.get(
    "/publish/destinations",
    { ...guard, schema: { response: replies(Type.Object({ destinations: Type.Array(Destination) })) } },
    async (request) => ({ destinations: await Promise.all((await listDestinations(request.user!.id)).map(toJson)) }),
  );

  app.post(
    "/publish/destinations",
    {
      ...guard,
      schema: {
        body: Type.Object(
          {
            kind: Type.Enum([...DESTINATION_KINDS]),
            name: Name,
            config: Type.Optional(
              Type.Object(
                {
                  path: Type.Optional(Type.String({ description: "folder: an existing folder outside the library" })),
                  layout: Type.Optional(Layout),
                  albums: Type.Optional(
                    Type.Boolean({ description: "immich: put photos in albums named as in Lifer" }),
                  ),
                },
                { additionalProperties: false },
              ),
            ),
            rule: Type.Optional(Rule),
            hideSensitive: Type.Optional(Type.Boolean()),
            retireReplaced: Type.Optional(Type.Boolean()),
          },
          { additionalProperties: false },
        ),
        response: replies(Destination),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { kind, name, config = {}, rule, hideSensitive = true, retireReplaced = false } = request.body;
      let stored: Record<string, unknown>;
      if (kind === "folder") {
        if (!config.path) return reply.code(400).send({ error: "Choose a folder" });
        const checked = await checkExportFolder(config.path);
        if ("error" in checked) return reply.code(400).send({ error: checked.error });
        stored = { path: checked.dir, layout: config.layout ?? "library" };
      } else if (kind === "immich") {
        if (!(await loadLink(userId))) return reply.code(400).send({ error: "Link an Immich server first" });
        stored = { albums: config.albums ?? true };
      } else {
        if (!applePhotosAvailable()) return reply.code(400).send({ error: "Apple Photos is only on a Mac" });
        stored = {};
      }
      const res = await pool.query<{ id: string }>(
        `INSERT INTO publish_destinations (user_id, kind, name, config, rule, hide_sensitive, retire_replaced)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [userId, kind, name.trim(), stored, rule ?? {}, hideSensitive, retireReplaced],
      );
      return await toJson((await loadDestination(res.rows[0].id, userId))!);
    },
  );

  app.patch(
    "/publish/destinations/:id",
    {
      ...byId,
      schema: {
        params: IdParams,
        body: Type.Object(
          {
            name: Type.Optional(Name),
            config: Type.Optional(
              Type.Object(
                { layout: Type.Optional(Layout), albums: Type.Optional(Type.Boolean()) },
                { additionalProperties: false },
              ),
            ),
            rule: Type.Optional(Rule),
            hideSensitive: Type.Optional(Type.Boolean()),
            retireReplaced: Type.Optional(Type.Boolean()),
            paused: Type.Optional(Type.Boolean()),
          },
          { additionalProperties: false },
        ),
        response: replies(Destination),
      },
    },
    async (request, reply) => {
      const dest = await owned(request, reply);
      if (!dest) return reply;
      const b = request.body;
      const rule = b.rule ?? dest.rule;
      await pool.query(
        `UPDATE publish_destinations
            SET name = $2, config = config || $3::jsonb, rule = $4, hide_sensitive = $5, retire_replaced = $6,
                paused = $7, confirmed_at = CASE WHEN $8 THEN NULL ELSE confirmed_at END
          WHERE id = $1`,
        [
          dest.id,
          b.name?.trim() ?? dest.name,
          b.config ?? {},
          rule,
          b.hideSensitive ?? dest.hideSensitive,
          b.retireReplaced ?? dest.retireReplaced,
          b.paused ?? dest.paused,
          widens(dest.rule, rule),
        ],
      );
      const next = (await loadDestination(dest.id, dest.userId))!;
      if (next.paused) publishJob(next.id).cancel();
      else if (next.confirmedAt) requestPublish(next);
      return await toJson(next);
    },
  );

  // Removes the destination and its ledger; whatever was sent stays where it went.
  app.delete(
    "/publish/destinations/:id",
    {
      ...byId,
      schema: {
        params: IdParams,
        querystring: Type.Object({
          freeCopies: Flag("1 to also delete an Apple Photos destination's kept copies, which Photos may still use"),
        }),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const dest = await owned(request, reply);
      if (!dest) return reply;
      const job = publishJob(dest.id);
      job.cancel();
      await job.settled();
      await pool.query(`DELETE FROM publish_destinations WHERE id = $1`, [dest.id]);
      dropPublishJob(dest.id);
      if (dest.kind === "applePhotos" && request.query.freeCopies === "1") await freeKeptCopies(dest.id);
      return { ok: true };
    },
  );

  // Counts what a run would send, and sends nothing.
  app.post(
    "/publish/destinations/:id/preview",
    { ...byId, schema: { params: IdParams, response: replies(Started) } },
    async (request, reply) => {
      const dest = await owned(request, reply);
      if (!dest) return reply;
      if (!requestPublish(dest, { dryRun: true }))
        return reply.code(409).send({ error: "This destination is already publishing" });
      return { started: true };
    },
  );

  app.post(
    "/publish/destinations/:id/confirm",
    { ...byId, schema: { params: IdParams, response: replies(Started) } },
    async (request, reply) => {
      const dest = await owned(request, reply);
      if (!dest) return reply;
      await pool.query(`UPDATE publish_destinations SET confirmed_at = now(), paused = false WHERE id = $1`, [dest.id]);
      return { started: requestPublish((await loadDestination(dest.id, dest.userId))!) };
    },
  );

  app.post(
    "/publish/destinations/:id/run",
    { ...byId, schema: { params: IdParams, response: replies(Started) } },
    async (request, reply) => {
      const dest = await owned(request, reply);
      if (!dest) return reply;
      if (!dest.confirmedAt)
        return reply
          .code(409)
          .send({ error: "Preview this destination and press Publish first", code: "not_confirmed" });
      if (dest.paused) return reply.code(409).send({ error: "Resume this destination first", code: "paused" });
      return { started: requestPublish(dest) };
    },
  );

  // Stops between files, so nothing is half sent.
  app.post(
    "/publish/destinations/:id/cancel",
    { ...byId, schema: { params: IdParams, response: replies(Ok) } },
    async (request, reply) => {
      const dest = await owned(request, reply);
      if (!dest) return reply;
      if (!publishJob(dest.id).cancel()) return reply.code(409).send({ error: "Nothing is publishing" });
      return { ok: true };
    },
  );

  for (const [route, paused] of [
    ["pause", true],
    ["resume", false],
  ] as const) {
    app.post(
      `/publish/destinations/:id/${route}`,
      { ...byId, schema: { params: IdParams, response: replies(Destination) } },
      async (request, reply) => {
        const dest = await owned(request, reply);
        if (!dest) return reply;
        await pool.query(`UPDATE publish_destinations SET paused = $2 WHERE id = $1`, [dest.id, paused]);
        const next = (await loadDestination(dest.id, dest.userId))!;
        if (paused) publishJob(dest.id).cancel();
        else if (next.confirmedAt) requestPublish(next);
        return await toJson(next);
      },
    );
  }

  app.get(
    "/publish/destinations/:id/status",
    { ...byId, schema: { params: IdParams, response: replies(Status) } },
    async (request, reply) => {
      const dest = await owned(request, reply);
      if (!dest) return reply;
      return publishJob(dest.id).status;
    },
  );
}
