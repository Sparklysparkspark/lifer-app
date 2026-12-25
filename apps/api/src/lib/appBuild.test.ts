import { afterEach, describe, expect, it, vi } from "vitest";

const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [{ id: "u1" }] }));
vi.mock("@lifer/core/db.js", () => ({ pool: { query: (sql: string, params?: unknown[]) => query(sql, params) } }));

async function load(value: string | undefined) {
  vi.resetModules();
  if (value === undefined) vi.stubEnv("LIFER_APP_BUILD", undefined as unknown as string);
  else vi.stubEnv("LIFER_APP_BUILD", value);
  const { log } = await import("@lifer/core/lib/log.js");
  const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
  return { ...(await import("./appBuild.js")), warn };
}

describe("appBuild", () => {
  it("names the app in messages", async () => {
    expect((await load(undefined)).appName()).toBe("Lifer");
    expect((await load("beaver")).appName()).toBe("Beaver");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    query.mockClear();
  });

  it("is Lifer with no setting, silently", async () => {
    const { appBuild, warn } = await load(undefined);
    expect(appBuild()).toBe("lifer");
    expect(warn).not.toHaveBeenCalled();
  });

  it("is Beaver when the shell says so", async () => {
    expect((await load("beaver")).appBuild()).toBe("beaver");
  });

  it("is Lifer for an unknown value, with one warning", async () => {
    const { appBuild, warn } = await load("otter");
    expect(appBuild()).toBe("lifer");
    expect(appBuild()).toBe("lifer");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("offers Publish in Beaver, not in Lifer with Wildlife alone", async () => {
    expect((await load(undefined)).publishAvailable(["wildlife"])).toBe(false);
    expect((await load("beaver")).publishAvailable(["wildlife"])).toBe(true);
  });

  it("offers Publish to a Lifer server account that already has another mode", async () => {
    vi.stubEnv("SINGLE_USER_MODE", "0");
    expect((await load(undefined)).publishAvailable(["wildlife", "general"])).toBe(true);
    vi.stubEnv("SINGLE_USER_MODE", "1");
    expect((await load(undefined)).publishAvailable(["wildlife", "general"])).toBe(false);
  });

  it.each([
    [undefined, ["wildlife"]],
    ["beaver", ["general"]],
  ])("starts a new desktop account in the build's default modes (%s)", async (build, modes) => {
    await load(build);
    const { getOrCreateLocalUser } = await import("../auth/session.js");
    await getOrCreateLocalUser();
    expect(query.mock.calls[0][0]).toContain("INSERT INTO users");
    expect(query.mock.calls[0][1]?.[2]).toEqual(modes);
  });
});
