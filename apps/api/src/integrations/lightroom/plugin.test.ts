import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installPlugin, pluginState } from "./plugin.js";

describe.skipIf(process.platform !== "darwin" && process.platform !== "win32")("Lightroom plugin install", () => {
  let support: string;
  const modules = () => path.join(support, "Modules");
  const installed = () => path.join(modules(), "lifer.lrplugin");

  beforeEach(() => {
    // Never the real Lightroom folder.
    support = mkdtempSync(path.join(tmpdir(), "lifer-lr-support-"));
    process.env.LIFER_LIGHTROOM_SUPPORT_DIR = support;
  });
  afterEach(() => {
    chmodSync(support, 0o755);
    if (existsSync(modules())) chmodSync(modules(), 0o755);
    rmSync(support, { recursive: true, force: true });
    delete process.env.LIFER_LIGHTROOM_SUPPORT_DIR;
  });

  it("creates the Modules folder and copies the plugin in, without its tests", async () => {
    expect(await pluginState()).toEqual({ available: true, installed: "none", folder: modules() });
    await installPlugin();
    expect(existsSync(path.join(installed(), "Info.lua"))).toBe(true);
    expect(existsSync(path.join(installed(), "tests"))).toBe(false);
    expect((await pluginState()).installed).toBe("current");
  });

  it("replaces an older copy in place", async () => {
    mkdirSync(installed(), { recursive: true });
    writeFileSync(path.join(installed(), "Info.lua"), "return { VERSION = { major = 0, minor = 9, revision = 0 } }");
    writeFileSync(path.join(installed(), "Old.lua"), "");
    expect((await pluginState()).installed).toBe("older");
    await installPlugin();
    expect(readFileSync(path.join(installed(), "Info.lua"), "utf8")).toMatch(/LrPluginName/);
    expect(existsSync(path.join(installed(), "Old.lua"))).toBe(false);
    expect((await pluginState()).installed).toBe("current");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "names the folder when it can't be written",
    async () => {
      mkdirSync(modules());
      chmodSync(modules(), 0o555);
      await expect(installPlugin()).rejects.toThrow(modules());
    },
  );

  it("offers nothing without Lightroom", async () => {
    process.env.LIFER_LIGHTROOM_SUPPORT_DIR = path.join(support, "missing");
    const state = await pluginState();
    // The app's own folder can still be there on a machine that has Lightroom.
    if (!existsSync("/Applications/Adobe Lightroom Classic")) expect(state.available).toBe(false);
  });
});
