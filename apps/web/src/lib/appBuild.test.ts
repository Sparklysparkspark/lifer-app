// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { appBuild, appName } from "./appBuild";

const win = window as { __LIFER_APP__?: string };

describe("appBuild", () => {
  afterEach(() => delete win.__LIFER_APP__);

  it("is Lifer unless the Beaver shell says otherwise", () => {
    expect([appBuild(), appName()]).toEqual(["lifer", "Lifer"]);
    win.__LIFER_APP__ = "beaver";
    expect([appBuild(), appName()]).toEqual(["beaver", "Beaver"]);
    win.__LIFER_APP__ = "otter";
    expect(appBuild()).toBe("lifer");
  });
});
