import type { FastifyReply, FastifyRequest } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Each user's modes, as users.modes holds them.
let users: string[][] = [];
const query = vi.fn(async (sql: string) => {
  if (sql.includes("unnest")) return { rows: [...new Set(users.flat())].map((mode) => ({ mode })) };
  return { rows: users.slice(0, 1).map((modes) => ({ modes })) };
});
vi.mock("@lifer/core/db.js", () => ({ pool: { query: (sql: string) => query(sql) } }));
let build = "lifer";
vi.mock("./appBuild.js", () => ({ appBuild: () => build }));

const { capturesFor, forgetModes, importModeFor, installHasMode, userModes, viewModeHook, viewModes } =
  await import("./modes.js");

describe("installHasMode", () => {
  beforeEach(() => {
    users = [];
    query.mockClear();
    forgetModes();
  });

  it("follows the build's default before the first account exists", async () => {
    expect(await installHasMode("wildlife")).toBe(true);
    expect(await installHasMode("general")).toBe(false);
  });

  it("follows Beaver's default, General alone, before the first account exists", async () => {
    build = "beaver";
    expect(await installHasMode("wildlife")).toBe(false);
    expect(await installHasMode("general")).toBe(true);
    build = "lifer";
  });

  it("is on for a mode any account has on", async () => {
    users = [["wildlife"]];
    expect(await installHasMode("wildlife")).toBe(true);
    expect(await installHasMode("vehicles")).toBe(false);
  });

  it("is off for Wildlife when the only account has General alone", async () => {
    users = [["general"]];
    expect(await installHasMode("wildlife")).toBe(false);
    expect(await installHasMode("general")).toBe(true);
  });

  it("asks the database once accounts exist", async () => {
    users = [["wildlife"]];
    await installHasMode("wildlife");
    await installHasMode("general");
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe("userModes", () => {
  beforeEach(() => forgetModes());

  it("reads the account's modes, and Wildlife for an unknown account", async () => {
    users = [["general", "sports"]];
    expect(await userModes("a")).toEqual(["general", "sports"]);
    users = [];
    expect(await userModes("b")).toEqual(["wildlife"]);
  });
});

describe("capturesFor", () => {
  it("is exactly `captures` for Wildlife alone, so Lifer's SQL doesn't change", () => {
    expect(capturesFor(["wildlife"])).toBe("captures");
  });

  it("filters library_captures by the modes, in one order whatever the order given", () => {
    const both = "(SELECT * FROM library_captures WHERE domain IN ('wildlife', 'general'))";
    expect(capturesFor(["wildlife", "general"])).toBe(both);
    expect(capturesFor(["general", "wildlife", "general"])).toBe(both);
    expect(capturesFor(["general"])).toBe("(SELECT * FROM library_captures WHERE domain IN ('general'))");
  });

  it("refuses an unknown mode and an empty list", () => {
    expect(() => capturesFor(["general", "x'); DROP TABLE users; --" as never])).toThrow(/Unknown mode/);
    expect(() => capturesFor([])).toThrow();
  });
});

describe("viewModes", () => {
  beforeEach(() => forgetModes());

  const asRequest = (viewMode?: string) => ({ user: { id: "a" }, viewMode }) as unknown as FastifyRequest;

  it("is the account's modes", async () => {
    users = [["wildlife", "general"]];
    expect(await viewModes(asRequest())).toEqual(["wildlife", "general"]);
  });

  it("narrows to the view's mode, and refuses one that's off", async () => {
    users = [["wildlife", "general"]];
    expect(await viewModes(asRequest("general"))).toEqual(["general"]);
    forgetModes();
    users = [["wildlife"]];
    await expect(viewModes(asRequest("general"))).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe("viewModeHook", () => {
  const run = async (url: string, query: Record<string, unknown>) => {
    const request = { url, query } as unknown as FastifyRequest;
    let status: number | undefined;
    const reply = { code: (c: number) => ((status = c), { send: () => undefined }) } as unknown as FastifyReply;
    await viewModeHook(request, reply);
    return { status, viewMode: request.viewMode, query };
  };

  it("takes the view's mode off the query on the view's paths only", async () => {
    expect(await run("/api/gallery/months?mode=general", { mode: "general" })).toEqual({
      status: undefined,
      viewMode: "general",
      query: {},
    });
    expect(await run("/api/gallery?mode=all", { mode: "all", limit: "5" })).toMatchObject({
      viewMode: undefined,
      query: { limit: "5" },
    });
    // A route outside the view keeps its own `mode`.
    expect(await run("/api/settings/files?mode=general", { mode: "general" })).toMatchObject({
      viewMode: undefined,
      query: { mode: "general" },
    });
    expect((await run("/api/gallery?mode=cats", { mode: "cats" })).status).toBe(400);
  });
});

describe("importModeFor", () => {
  const outcomes = {
    settled: { status: "settled" },
    unsure: { status: "unsure" },
    notWildlife: { status: "not-wildlife", sure: true },
    noAnimal: { status: "not-wildlife", sure: false },
  } as const;
  const decide = async (modes: string[], vehicle?: { named: boolean; kind: "car" | null } | null) => {
    const answers: Record<string, string | null> = {};
    for (const [name, outcome] of Object.entries(outcomes)) {
      forgetModes();
      users = [modes];
      answers[name] = await importModeFor("a", outcome, vehicle);
    }
    return answers;
  };

  it("keeps today's path for a Wildlife-only account", async () => {
    expect(await decide(["wildlife"])).toEqual({
      settled: "wildlife",
      unsure: null,
      notWildlife: null,
      noAnimal: null,
    });
  });

  it("makes every photo General with General alone", async () => {
    expect(await decide(["general"])).toEqual({
      settled: "general",
      unsure: "general",
      notWildlife: "general",
      noAnimal: "general",
    });
  });

  it("makes only a sure not-wildlife photo General with both on", async () => {
    expect(await decide(["wildlife", "general"])).toEqual({
      settled: "wildlife",
      unsure: null,
      notWildlife: "general",
      noAnimal: null,
    });
  });

  it("makes every photo Sports with Sports alone", async () => {
    expect(await decide(["sports"])).toEqual({
      settled: "sports",
      unsure: "sports",
      notWildlife: "sports",
      noAnimal: "sports",
    });
  });

  it("never guesses Sports when another mode is on", async () => {
    expect(await decide(["general", "sports"])).toEqual({
      settled: "general",
      unsure: "general",
      notWildlife: "general",
      noAnimal: "general",
    });
    expect(await decide(["wildlife", "sports"])).toEqual({
      settled: "wildlife",
      unsure: null,
      notWildlife: null,
      noAnimal: null,
    });
  });

  const sets = [["wildlife"], ["general"], ["wildlife", "general"], ["sports"], ["general", "sports"]];
  const looks = [undefined, null, { named: true, kind: null }, { named: false, kind: "car" as const }];

  it("answers as without a vehicle check for every set without Vehicles", async () => {
    for (const modes of sets) {
      const before = await decide(modes);
      for (const look of looks) expect(await decide(modes, look)).toEqual(before);
    }
  });

  it("files a named or seen vehicle as Vehicles, after a settled wildlife match", async () => {
    for (const look of looks.slice(2))
      expect(await decide(["wildlife", "general", "vehicles"], look)).toEqual({
        settled: "wildlife",
        unsure: "vehicles",
        notWildlife: "vehicles",
        noAnimal: "vehicles",
      });
    expect(await decide(["wildlife", "vehicles"], { named: false, kind: null })).toEqual({
      settled: "wildlife",
      unsure: null,
      notWildlife: null,
      noAnimal: null,
    });
    expect(await decide(["general", "vehicles"], { named: false, kind: null })).toEqual({
      settled: "general",
      unsure: "general",
      notWildlife: "general",
      noAnimal: "general",
    });
  });

  it("makes every photo Vehicles with neither Wildlife nor General on", async () => {
    for (const modes of [["vehicles"], ["vehicles", "sports"]])
      expect(await decide(modes)).toEqual({
        settled: "vehicles",
        unsure: "vehicles",
        notWildlife: "vehicles",
        noAnimal: "vehicles",
      });
  });
});
