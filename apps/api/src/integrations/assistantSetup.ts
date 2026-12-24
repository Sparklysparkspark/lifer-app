import { createReadStream, existsSync } from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { PORT, SINGLE_USER_MODE } from "@lifer/core/config.js";
import { requireAuth } from "../auth/session.js";
import { issuePluginKey } from "../plugins/pairing.js";
import { Nullable, replies, withSchemas } from "../lib/schema.js";
import { appName } from "../lib/appBuild.js";

const AssistantSetup = Type.Object({
  available: Type.Boolean({ description: "This install ships the assistant server, so setup needs nothing else" }),
  download: Type.Boolean({ description: "The assistant server file can be downloaded (GET /assistant/script)" }),
  command: Nullable(Type.String({ description: "The program an assistant starts" })),
  script: Nullable(Type.String({ description: "The assistant server file it runs" })),
  url: Nullable(Type.String({ description: "Where this Lifer answers" })),
});

/** What the assistant's key can do: read the library and make albums, nothing else. */
export const ASSISTANT_SCOPES = [
  "gallery.read",
  "species.read",
  "stats.read",
  "trips.read",
  "album.read",
  "album.write",
  "collection.read",
];
// Held like a connected app's key, so setting up again replaces it instead of adding another.
const ASSISTANT_KEY_ID = "lifer.assistant";

// The API build writes the assistant server beside the API's own entry (dist/lifer-mcp.mjs). The
// desktop app also ships a copy at <resources>/mcp/lifer-mcp.mjs, the path earlier setups point at.
const builtScript = (): string | null => {
  const entry = process.argv[1];
  if (!entry) return null;
  const script = path.join(path.dirname(entry), "lifer-mcp.mjs");
  return existsSync(script) ? path.resolve(script) : null;
};
function bundledScript(): string | null {
  const entry = process.argv[1];
  if (!entry) return null;
  const script = path.join(path.dirname(entry), "..", "..", "mcp", "lifer-mcp.mjs");
  return existsSync(script) ? path.resolve(script) : builtScript();
}

export async function assistantSetupRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  app.get(
    "/assistant/setup",
    { preValidation: requireAuth, schema: { response: replies(AssistantSetup) } },
    async () => {
      // On the desktop app the assistant runs on the bundled Node; a server's owner downloads it.
      const script = SINGLE_USER_MODE ? bundledScript() : null;
      return script
        ? { available: true, download: false, command: process.execPath, script, url: `http://127.0.0.1:${PORT}` }
        : { available: false, download: builtScript() !== null, command: null, script: null, url: null };
    },
  );

  app.get(
    "/assistant/script",
    {
      preValidation: requireAuth,
      schema: {
        description: "The assistant (MCP) server as one file, run with Node 22 or later on the assistant's computer.",
        response: replies(Type.Unknown()),
      },
    },
    async (_request, reply) => {
      const script = builtScript();
      if (!script) return reply.code(404).send({ error: `This ${appName()} doesn't include the assistant file` });
      reply.header("Content-Type", "text/javascript; charset=utf-8");
      reply.header("Content-Disposition", 'attachment; filename="lifer-mcp.mjs"');
      return reply.send(createReadStream(script));
    },
  );

  // A new key for the assistant, replacing the one an earlier setup made (its token is shown only
  // once, so it can't be handed out again). Session auth only, like every key route.
  app.post(
    "/assistant/key",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object({ name: Type.String({ minLength: 1, maxLength: 200 }) }, { additionalProperties: false }),
        response: replies(Type.Object({ token: Type.String() })),
      },
    },
    async (request) => ({
      token: await issuePluginKey(
        request.user!.id,
        ASSISTANT_KEY_ID,
        request.body.name.trim() || "Assistant",
        ASSISTANT_SCOPES,
      ),
    }),
  );
}
