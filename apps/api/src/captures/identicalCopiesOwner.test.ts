// The identical-copies look is one job per server: another user sees it idle and can't cancel it.
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

const who = vi.hoisted(() => ({ id: "eeeeeeee-0000-4000-8000-000000000c01" }));

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown }) => {
    request.user = { id: who.id, email: "copies@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});

describe("identical copies job", () => {
  it("is only seen and cancelled by the user who started it", async () => {
    const { pool } = await import("@lifer/core/db.js");
    // Never answers, so the job is still running while the other user looks.
    vi.spyOn(pool, "query").mockReturnValue(new Promise(() => {}) as never);
    const { captureVersionRoutes } = await import("./versions.js");
    const app = Fastify();
    await app.register(captureVersionRoutes, { prefix: "/api" });
    await app.ready();
    const status = async () => (await app.inject({ method: "GET", url: "/api/captures/identical-copies" })).json();
    const cancel = async () =>
      (await app.inject({ method: "POST", url: "/api/captures/identical-copies/cancel" })).json();

    expect((await app.inject({ method: "POST", url: "/api/captures/identical-copies" })).statusCode).toBe(202);
    const owner = who.id;
    who.id = "eeeeeeee-0000-4000-8000-000000000c02";
    expect((await status()).running).toBe(false);
    expect(await cancel()).toEqual({ cancelled: false });
    who.id = owner;
    expect((await status()).running).toBe(true);
    expect(await cancel()).toEqual({ cancelled: true });
    await app.close();
  });
});
