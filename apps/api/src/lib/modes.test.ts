import { beforeEach, describe, expect, it, vi } from "vitest";

// Each user's modes, as users.modes holds them.
let users: string[][] = [];
const query = vi.fn(async (sql: string) => {
  if (sql.includes("unnest")) return { rows: [...new Set(users.flat())].map((mode) => ({ mode })) };
  return { rows: users.slice(0, 1).map((modes) => ({ modes })) };
});
vi.mock("@lifer/core/db.js", () => ({ pool: { query: (sql: string) => query(sql) } }));

const { forgetModes, installHasMode, userModes } = await import("./modes.js");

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
