import type { Mode } from "@lifer/shared";
import type { SessionUser } from "./auth/session.js";

declare module "fastify" {
  interface FastifyRequest {
    user?: SessionUser;
    /** Set when a paired phone's device key (not a session or the desktop credential) made the request. */
    deviceKey?: boolean;
    /** The API key's name when a key (not a session) made the request; a paired app's is its manifest name. */
    apiKeyName?: string;
    /** The API key's id and scopes when a key made the request. */
    apiKeyId?: string;
    apiKeyScopes?: string[];
    /** The one mode a `?mode=` view narrows to (lib/modes.ts viewModeHook); unset means every mode that's on. */
    viewMode?: Mode;
  }
}
