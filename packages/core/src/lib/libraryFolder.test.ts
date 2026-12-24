import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "lifer-libfolder-"));
  vi.resetModules();
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.doUnmock("../config.js");
  vi.doUnmock("../localSettings.js");
  vi.doUnmock("node:fs");
  vi.doUnmock("node:fs/promises");
  vi.useRealTimers();
});

async function load(dataDir: string, singleUser: boolean, appDataDir = root) {
  vi.doMock("../config.js", () => ({
    DATA_DIR: dataDir,
    APP_DATA_DIR: appDataDir,
    SINGLE_USER_MODE: singleUser,
    LIBRARY_ROOTS: [],
  }));
  return import("./libraryFolder.js");
}

describe("checkLibraryFolder", () => {
  it("is ok while the library folder exists", async () => {
    const { checkLibraryFolder } = await load(root, false);
    expect(await checkLibraryFolder()).toEqual({ ok: true, importsHeldLocally: false, problems: [] });
  });

  it("reports a missing library folder with the Docker fix on a server", async () => {
    const gone = path.join(root, "Lifer");
    const { checkLibraryFolder, knownLibraryProblem } = await load(gone, false);
    const status = await checkLibraryFolder();
    expect(status.ok).toBe(false);
    expect(status.problems).toHaveLength(1);
    expect(status.problems[0]).toMatchObject({ folder: "library", path: gone, problem: "missing" });
    expect(status.problems[0].message).toMatch(/Docker setup/);
    expect(knownLibraryProblem(status)).toBe(status.problems[0]);
  });

  it("points desktop users at Settings instead", async () => {
    const { checkLibraryFolder } = await load(path.join(root, "gone"), true);
    expect((await checkLibraryFolder()).problems[0].message).toMatch(/Settings > Storage/);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "reports a folder it can't write to",
    async () => {
      const locked = path.join(root, "Lifer");
      mkdirSync(locked, 0o500);
      const { checkLibraryFolder } = await load(locked, false);
      expect((await checkLibraryFolder()).problems[0]).toMatchObject({ folder: "library", problem: "unreadable" });
      chmodSync(locked, 0o700);
    },
  );

  it("calls a folder that doesn't answer unreachable, with one probe in flight", async () => {
    const hung = path.join(root, "NAS");
    const real = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    const fine = { isDirectory: () => true, nlink: 1 };
    const stat = vi.fn((p: string) => (p === hung ? new Promise(() => {}) : Promise.resolve(fine)));
    vi.doMock("node:fs/promises", () => ({ ...real, stat, access: async () => {} }));
    vi.useFakeTimers();
    const { checkLibraryFolder, CHECK_TIMEOUT_MS, knownLibraryProblem } = await load(hung, false);
    for (let i = 0; i < 2; i++) {
      const pending = checkLibraryFolder();
      await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
      const status = await pending;
      expect(status.problems).toMatchObject([{ folder: "library", problem: "unreachable" }]);
      // Unknown, so it never blocks work on its own.
      expect(knownLibraryProblem(status)).toBeUndefined();
    }
    expect(stat.mock.calls.filter(([p]) => p === hung)).toHaveLength(1);
  });

  it("takes a slow folder's late answer as the status once it comes", async () => {
    vi.useFakeTimers();
    const slow = path.join(root, "NAS");
    const { checkLibraryFolder, CHECK_TIMEOUT_MS, libraryUnreachable, setLibraryProbe } = await load(slow, true);
    setLibraryProbe((dir) =>
      dir === slow ? new Promise((r) => setTimeout(() => r(null), CHECK_TIMEOUT_MS + 1_000)) : Promise.resolve(null),
    );
    const pending = checkLibraryFolder();
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
    expect((await pending).problems).toMatchObject([{ problem: "unreachable" }]);
    expect(libraryUnreachable()).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(libraryUnreachable()).toBe(false);
  });

  it("keeps a newer check's answer when an older check times out after it", async () => {
    vi.useFakeTimers();
    const nas = path.join(root, "NAS");
    const { checkLibraryFolder, CHECK_TIMEOUT_MS, libraryUnreachable, setLibraryProbe } = await load(nas, true);
    setLibraryProbe((dir) => (dir === nas ? new Promise(() => {}) : Promise.resolve(null)));
    const older = checkLibraryFolder();
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS / 2);
    // The drive answers again before the older check gives up on it.
    setLibraryProbe(null);
    mkdirSync(nas);
    expect((await checkLibraryFolder()).ok).toBe(true);
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
    expect((await older).ok).toBe(true);
    expect(libraryUnreachable()).toBe(false);
  });

  async function desktopWithStatSpy(dataDir: string, appDataDir = root) {
    vi.useFakeTimers();
    const real = await vi.importActual<typeof import("node:fs")>("node:fs");
    const statSync = vi.fn(real.statSync);
    vi.doMock("node:fs", () => ({ ...real, statSync }));
    vi.doMock("../localSettings.js", () => ({
      readLocalSettings: () => ({ librarySeen: dataDir }),
      writeLocalSettings: () => {},
    }));
    return { statSync, ...(await load(dataDir, true, appDataDir)) };
  }

  it("still finds an unplugged library drive while only the app data folder didn't answer, never statting that", async () => {
    const appData = path.join(root, "hung");
    // A drive that's gone: no part of its path is there below where drives mount (or the root).
    const gone = path.join(path.sep, "Volumes", `lifer-test-gone-${process.pid}`, "Lifer");
    const { statSync, checkLibraryFolder, CHECK_TIMEOUT_MS, libraryUnplugged, setLibraryProbe } =
      await desktopWithStatSpy(gone, appData);
    setLibraryProbe((dir) => (dir === gone ? Promise.resolve("missing") : new Promise(() => {})));
    const pending = checkLibraryFolder();
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
    await pending;
    expect(libraryUnplugged()).toBe(true);
    expect(statSync.mock.calls.some(([p]) => p === appData)).toBe(false);
  });

  it("takes a slow folder's late answer without statting the drive", async () => {
    const gone = path.join(root, "Lifer");
    const { statSync, checkLibraryFolder, CHECK_TIMEOUT_MS, libraryUnreachable, setLibraryProbe } =
      await desktopWithStatSpy(gone);
    setLibraryProbe((dir) =>
      dir === gone
        ? new Promise((r) => setTimeout(() => r("missing"), CHECK_TIMEOUT_MS + 1_000))
        : Promise.resolve(null),
    );
    const pending = checkLibraryFolder();
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
    expect((await pending).importsHeldLocally).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(libraryUnreachable()).toBe(false);
    expect(statSync).not.toHaveBeenCalled();
  });

  it("holds imports on the desktop while the library folder doesn't answer", async () => {
    vi.useFakeTimers();
    const hung = path.join(root, "NAS");
    const { checkLibraryFolder, CHECK_TIMEOUT_MS, libraryUnplugged, setLibraryProbe } = await load(hung, true);
    setLibraryProbe((dir) => (dir === hung ? new Promise(() => {}) : Promise.resolve(null)));
    const pending = checkLibraryFolder();
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
    expect((await pending).importsHeldLocally).toBe(true);
    expect(libraryUnplugged()).toBe(true);
  });
});

describe("explainMissingLibraryFolder", () => {
  it("explains a failed write inside a missing library folder, and nothing else", async () => {
    const gone = path.join(root, "Lifer");
    const { explainMissingLibraryFolder } = await load(gone, false);
    const err = await explainMissingLibraryFolder(path.join(gone, "Lifer Photos", "Birds"));
    expect(err?.statusCode).toBe(503);
    expect(err?.message).toMatch(/is missing/);
    expect(await explainMissingLibraryFolder(path.join(root, "elsewhere"))).toBeNull();
  });
});
