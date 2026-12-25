import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installPlugin, pluginState } from "./plugin.js";
import { stampPlugin, stampedName } from "./stamp.js";

const source = path.resolve(import.meta.dirname, "../../../../../integrations/lightroom-classic/lifer.lrplugin");
const repoInfo = readFileSync(path.join(source, "Info.lua"), "utf8");
const repoName = readFileSync(path.join(source, "AppName.lua"), "utf8");
const versionOf = (info: string) =>
  /VERSION\s*=\s*\{\s*major\s*=\s*(\d+),\s*minor\s*=\s*(\d+),\s*revision\s*=\s*(\d+)/.exec(info)?.slice(1);

describe("stampPlugin", () => {
  it("leaves the repo's Lifer copy byte for byte", () => {
    expect(stampPlugin(repoInfo, repoName, "lifer")).toEqual({ info: repoInfo, appName: repoName });
  });

  it("stamps Beaver's name and generic titles, idempotently, keeping VERSION readable", () => {
    const beaver = stampPlugin(repoInfo, repoName, "beaver");
    expect(beaver.info).toMatch(/^local APP = "Beaver"$/m);
    expect(beaver.info).toMatch(/^local SPECIES_ONLY = false$/m);
    expect(beaver.appName).toBe('return "Beaver"\n');
    expect(stampPlugin(beaver.info, beaver.appName, "beaver")).toEqual(beaver);
    expect(versionOf(beaver.info)).toEqual(versionOf(repoInfo));
    expect(stampedName(beaver.info)).toBe("Beaver");
    expect(stampPlugin(beaver.info, beaver.appName, "lifer")).toEqual({ info: repoInfo, appName: repoName });
  });

  it("refuses a plugin without stamp lines, and reads an unstamped copy as Lifer's", () => {
    const old = "return { VERSION = { major = 1, minor = 0, revision = 0 } }";
    expect(() => stampPlugin(old, repoName, "beaver")).toThrow();
    expect(stampedName(old)).toBe("Lifer");
  });
});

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

  it("stamps the installed copy for the build, never the source", async () => {
    vi.resetModules();
    vi.stubEnv("LIFER_APP_BUILD", "beaver");
    try {
      const beaver = await import("./plugin.js");
      expect((await pluginState()).installed).toBe("none");
      await installPlugin();
      // A Lifer-stamped copy is out of date to Beaver, current to Lifer.
      expect((await pluginState()).installed).toBe("current");
      expect((await beaver.pluginState()).installed).toBe("older");
      await beaver.installPlugin();
      expect(readFileSync(path.join(installed(), "AppName.lua"), "utf8")).toBe('return "Beaver"\n');
      expect((await beaver.pluginState()).installed).toBe("current");
      expect((await pluginState()).installed).toBe("older");
      expect(readFileSync(path.join(source, "Info.lua"), "utf8")).toBe(repoInfo);
    } finally {
      vi.unstubAllEnvs();
    }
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
