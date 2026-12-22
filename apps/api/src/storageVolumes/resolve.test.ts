import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
const identity = { listMountedVolumes: vi.fn(), mountPathFor: vi.fn(), getVolumeId: vi.fn() };
let tmp: string;

async function load(desktop: boolean) {
  vi.resetModules();
  vi.doMock("@lifer/core/db.js", () => ({ pool: { query } }));
  vi.doMock("@lifer/core/config.js", () => ({ SINGLE_USER_MODE: desktop }));
  vi.doMock("./volumeIdentity.js", () => identity);
  return import("./resolve.js");
}

const rootRow = (overrides: Record<string, unknown> = {}) => ({
  kind: "root",
  label: "NAS",
  platform_volume_id: null,
  root_path: tmp,
  removed_at: null,
  ...overrides,
});

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "lifer-resolve-")));
  query.mockReset();
  for (const fn of Object.values(identity)) fn.mockReset();
});
afterEach(() => {
  vi.doUnmock("../db.js");
  vi.doUnmock("../config.js");
  vi.doUnmock("./volumeIdentity.js");
  rmSync(tmp, { recursive: true, force: true });
});

describe("resolveOriginalPath for a library root", () => {
  const original = { ref: "/stale", volume_id: "v1", volume_relative_path: "/Birds/heron.jpg" };

  it("joins the root path and the relative path when the folder is there", async () => {
    const { resolveOriginalPath } = await load(false);
    query.mockResolvedValueOnce({ rows: [rootRow()] });
    expect(await resolveOriginalPath(original)).toEqual({
      path: `${tmp}/Birds/heron.jpg`,
      connected: true,
      volumeLabel: "NAS",
    });
    expect(identity.listMountedVolumes).not.toHaveBeenCalled();
  });

  it("reports not connected when the folder is gone", async () => {
    const { resolveOriginalPath } = await load(false);
    query.mockResolvedValueOnce({ rows: [rootRow({ root_path: path.join(tmp, "unmounted") })] });
    expect(await resolveOriginalPath(original)).toEqual({ path: null, connected: false, volumeLabel: "NAS" });
  });

  it("reports not connected once the root is removed from the env", async () => {
    const { resolveOriginalPath } = await load(false);
    query.mockResolvedValueOnce({ rows: [rootRow({ removed_at: "2026-09-24T00:00:00Z" })] });
    expect((await resolveOriginalPath(original)).connected).toBe(false);
  });
});

describe("resolveChosenVolumeDestination for a library root", () => {
  it("writes under the root's Lifer Originals folder", async () => {
    const { resolveChosenVolumeDestination } = await load(false);
    query.mockResolvedValueOnce({ rows: [rootRow()] });
    expect(await resolveChosenVolumeDestination("u1", "v1")).toEqual({
      baseDir: `${tmp}/Lifer Originals`,
      mountPath: tmp,
      volumeId: "v1",
    });
  });
});

describe("tagWithRegisteredVolume", () => {
  it("tags against the most specific root", async () => {
    const inner = path.join(tmp, "trips");
    mkdirSync(inner);
    const { tagWithRegisteredVolume } = await load(false);
    query.mockResolvedValueOnce({
      rows: [
        { id: "outer", root_path: tmp },
        { id: "inner", root_path: inner },
      ],
    });
    expect(await tagWithRegisteredVolume("u1", `${inner}/Alaska/a.jpg`)).toEqual({
      volumeId: "inner",
      volumeRelativePath: "/Alaska/a.jpg",
    });
  });

  it("tags a realpath against a root configured through a symlink, and still rebuilds the path", async () => {
    // A NAS root listed as a symlink: assertAllowedPath hands back the realpath of files under it.
    const nas = path.join(tmp, "nas");
    mkdirSync(path.join(nas, "Birds"), { recursive: true });
    const linkedNas = path.join(tmp, "linked-nas");
    symlinkSync(nas, linkedNas);
    const { tagWithRegisteredVolume, resolveOriginalPath } = await load(false);
    query.mockResolvedValueOnce({ rows: [{ id: "nas", root_path: linkedNas }] });
    const tag = await tagWithRegisteredVolume("u1", path.join(nas, "Birds", "a.jpg"));
    expect(tag).toEqual({ volumeId: "nas", volumeRelativePath: "/Birds/a.jpg" });
    query.mockResolvedValueOnce({ rows: [rootRow({ root_path: linkedNas })] });
    const resolved = await resolveOriginalPath({
      ref: "/stale",
      volume_id: "nas",
      volume_relative_path: tag.volumeRelativePath,
    });
    expect(resolved.path).toBe(path.join(linkedNas, "Birds", "a.jpg"));
  });

  it("doesn't tag a file reached through a symlink leading out of the root", async () => {
    const nas = path.join(tmp, "nas");
    const elsewhere = path.join(tmp, "elsewhere");
    mkdirSync(nas);
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, path.join(nas, "escape"));
    const { tagWithRegisteredVolume } = await load(false);
    query.mockResolvedValueOnce({ rows: [{ id: "nas", root_path: nas }] });
    expect(await tagWithRegisteredVolume("u1", path.join(nas, "escape", "a.jpg"))).toEqual({
      volumeId: null,
      volumeRelativePath: null,
    });
  });

  it("doesn't match a sibling that only shares a name prefix", async () => {
    const { tagWithRegisteredVolume } = await load(false);
    query.mockResolvedValueOnce({ rows: [{ id: "r", root_path: tmp }] });
    expect(await tagWithRegisteredVolume("u1", `${tmp}-other/a.jpg`)).toEqual({
      volumeId: null,
      volumeRelativePath: null,
    });
  });

  it("never runs drive detection on a server", async () => {
    const { tagWithRegisteredVolume } = await load(false);
    query.mockResolvedValueOnce({ rows: [] });
    expect(await tagWithRegisteredVolume("u1", "/somewhere/a.jpg")).toEqual({
      volumeId: null,
      volumeRelativePath: null,
    });
    expect(identity.mountPathFor).not.toHaveBeenCalled();
    expect(identity.getVolumeId).not.toHaveBeenCalled();
  });

  it("still tags against a registered drive on desktop", async () => {
    const { tagWithRegisteredVolume } = await load(true);
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ id: "drive1" }] });
    identity.mountPathFor.mockResolvedValue("/Volumes/Ext");
    identity.getVolumeId.mockResolvedValue("UUID-1");
    expect(await tagWithRegisteredVolume("u1", "/Volumes/Ext/Birds/a.jpg")).toEqual({
      volumeId: "drive1",
      volumeRelativePath: "/Birds/a.jpg",
    });
  });
});

describe("drives: shared mounted-volume listing and batch resolving", () => {
  const driveRow = (overrides: Record<string, unknown> = {}) => ({
    id: "d1",
    kind: "drive",
    label: "Field SSD",
    platform_volume_id: "UUID-1",
    root_path: null,
    removed_at: null,
    ...overrides,
  });

  it("lists the mounted drives once for many files resolved together", async () => {
    const { resolveOriginalPath } = await load(true);
    identity.listMountedVolumes.mockResolvedValue([{ platformVolumeId: "UUID-1", mountPath: "/Volumes/SSD" }]);
    query.mockResolvedValue({ rows: [driveRow()] });
    const files = ["/a.jpg", "/b.jpg", "/c.jpg"].map((rel) => ({
      ref: "/old",
      volume_id: "d1",
      volume_relative_path: rel,
    }));
    const resolved = await Promise.all(files.map((f) => resolveOriginalPath(f)));
    expect(resolved.map((r) => r.path)).toEqual(["/Volumes/SSD/a.jpg", "/Volumes/SSD/b.jpg", "/Volumes/SSD/c.jpg"]);
    expect(identity.listMountedVolumes).toHaveBeenCalledTimes(1);
  });

  it("lists again after a failed listing instead of keeping the failure", async () => {
    const { resolveOriginalPath } = await load(true);
    identity.listMountedVolumes
      .mockRejectedValueOnce(new Error("diskutil failed"))
      .mockResolvedValueOnce([{ platformVolumeId: "UUID-1", mountPath: "/Volumes/SSD" }]);
    query.mockResolvedValue({ rows: [driveRow()] });
    const file = { ref: "/old", volume_id: "d1", volume_relative_path: "/a.jpg" };
    await expect(resolveOriginalPath(file)).rejects.toThrow("diskutil failed");
    expect((await resolveOriginalPath(file)).path).toBe("/Volumes/SSD/a.jpg");
  });

  it("looks each volume up once for a batch, and keeps untagged and disconnected files apart", async () => {
    const { resolveOriginalPaths } = await load(true);
    identity.listMountedVolumes.mockResolvedValue([{ platformVolumeId: "UUID-1", mountPath: "/Volumes/SSD" }]);
    query.mockResolvedValueOnce({
      rows: [driveRow(), driveRow({ id: "d2", label: "Old Card", platform_volume_id: "UUID-2" })],
    });
    const resolved = await resolveOriginalPaths([
      { ref: "/library/a.jpg", volume_id: null, volume_relative_path: null },
      { ref: "/old", volume_id: "d1", volume_relative_path: "/b.jpg" },
      { ref: "/old", volume_id: "d1", volume_relative_path: "/c.jpg" },
      { ref: "/old", volume_id: "d2", volume_relative_path: "/d.jpg" },
    ]);
    expect(resolved).toEqual([
      { path: "/library/a.jpg", connected: true },
      { path: "/Volumes/SSD/b.jpg", connected: true, volumeLabel: "Field SSD" },
      { path: "/Volumes/SSD/c.jpg", connected: true, volumeLabel: "Field SSD" },
      { path: null, connected: false, volumeLabel: "Old Card" },
    ]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(identity.listMountedVolumes).toHaveBeenCalledTimes(1);
  });
});

describe("registerDrive re-adopting a drive's files", () => {
  it("matches files under a Windows drive root and keeps mount + relative path = ref", async () => {
    const { registerDrive, mountPrefix } = await load(true);
    expect(mountPrefix("D:\\", path.win32.sep)).toBe("D:\\");
    expect(mountPrefix("/Volumes/Ext", path.posix.sep)).toBe("/Volumes/Ext/");
    identity.mountPathFor.mockResolvedValue("/Volumes/Ext");
    identity.getVolumeId.mockResolvedValue("UUID-1");
    query.mockResolvedValueOnce({ rows: [{ id: "drive1" }] }).mockResolvedValueOnce({ rowCount: 2 });
    expect(await registerDrive("u1", "/Volumes/Ext/Birds", "Ext")).toEqual({
      id: "drive1",
      mountPath: "/Volumes/Ext",
      readopted: 2,
    });
    expect(query.mock.calls[1][1]).toEqual(["drive1", "/Volumes/Ext/", "u1", "/Volumes/Ext"]);
  });

  it("never re-adopts every file on the startup disk", async () => {
    const { registerDrive } = await load(true);
    identity.mountPathFor.mockResolvedValue("/");
    identity.getVolumeId.mockResolvedValue("UUID-ROOT");
    query.mockResolvedValueOnce({ rows: [{ id: "boot" }] });
    expect((await registerDrive("u1", "/Users/me/Photos", "Mac"))?.readopted).toBe(0);
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe("a volume id shared by several mounts (Btrfs subvolumes)", () => {
  const row = (last: string | null) => ({
    kind: "drive",
    label: "Home",
    platform_volume_id: "BTRFS-1",
    root_path: null,
    removed_at: null,
    last_known_mount_path: last,
  });
  const mounts = [
    { platformVolumeId: "BTRFS-1", mountPath: "/" },
    { platformVolumeId: "BTRFS-1", mountPath: "/home" },
  ];
  const file = { ref: "/old", volume_id: "d1", volume_relative_path: "/me/a.jpg" };

  it("uses the mount the drive was registered at", async () => {
    const { resolveOriginalPath } = await load(true);
    identity.listMountedVolumes.mockResolvedValue(mounts);
    query.mockResolvedValueOnce({ rows: [row("/home")] });
    expect((await resolveOriginalPath(file)).path).toBe("/home/me/a.jpg");
  });

  it("otherwise the most specific one", async () => {
    const { resolveOriginalPath } = await load(true);
    identity.listMountedVolumes.mockResolvedValue(mounts);
    query.mockResolvedValueOnce({ rows: [row("/mnt/gone")] });
    expect((await resolveOriginalPath(file)).path).toBe("/home/me/a.jpg");
  });
});

describe("the mounted drives listing", () => {
  it("looks again after a drive is registered, so a drive just plugged in shows connected", async () => {
    const { mountedVolumes, registerDrive } = await load(true);
    const drive = { mountPath: "/Volumes/Card", platformVolumeId: "card-id" };
    identity.listMountedVolumes.mockResolvedValueOnce([]).mockResolvedValueOnce([drive]);
    expect(await mountedVolumes(30_000)).toEqual([]);
    identity.mountPathFor.mockResolvedValue("/Volumes/Card");
    identity.getVolumeId.mockResolvedValue("card-id");
    query.mockResolvedValue({ rows: [{ id: "v1" }], rowCount: 0 });
    await registerDrive("u1", "/Volumes/Card/Birds", "Card");
    expect(await mountedVolumes(30_000)).toEqual([drive]);
  });
});
