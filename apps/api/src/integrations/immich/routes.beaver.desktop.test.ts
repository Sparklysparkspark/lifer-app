// Beaver's desktop links Immich to publish to it, but never syncs from it: the link routes ask for
// sign-in, the sync and album-choice routes answer 404 before anything is looked at.
import Fastify from "fastify";
import { afterAll, expect, it, vi } from "vitest";

process.env.SINGLE_USER_MODE = "1";
process.env.LIFER_APP_BUILD = "beaver";
process.env.LIFER_LAUNCH_TOKEN = "immich-beaver-desktop-test";
const fetchSpy = vi.fn();
vi.stubGlobal("fetch", fetchSpy);
vi.mock("../../auth/session.js", async (original) => ({
  ...(await original<object>()),
  requireAuth: async (_req: unknown, reply: { code(n: number): { send(b: object): void } }) =>
    reply.code(401).send({ error: "Not authenticated" }),
}));
const { immichRoutes } = await import("./routes.js");
const app = Fastify();
await app.register(immichRoutes, { prefix: "/api" });
afterAll(() => app.close());

it.each([
  ["GET", "/api/immich/status"],
  ["GET", "/api/immich/albums"],
  ["POST", "/api/immich/link"],
  ["DELETE", "/api/immich/link"],
] as const)("%s %s answers on Beaver's desktop", async (method, url) => {
  const res = await app.inject({ method, url, payload: method === "POST" ? {} : undefined });
  expect(res.statusCode).toBe(401);
  expect(fetchSpy).not.toHaveBeenCalled();
});

it.each([
  ["GET", "/api/immich/sync/status"],
  ["POST", "/api/immich/sync"],
  ["POST", "/api/immich/sync/cancel"],
  ["PUT", "/api/immich/settings"],
] as const)("%s %s stays server only", async (method, url) => {
  const res = await app.inject({ method, url, payload: method === "GET" ? undefined : {} });
  expect(res.statusCode).toBe(404);
  expect(res.json().code).toBe("server_only");
});
