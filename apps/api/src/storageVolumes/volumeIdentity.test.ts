import { describe, expect, it } from "vitest";
import { parseDfMountPath, parseFindmntRaw } from "./volumeIdentity.js";

describe("parseDfMountPath", () => {
  it("returns a plain mount path", () => {
    const out = "Filesystem 512-blocks Used Available Capacity Mounted on\n/dev/disk3s1 976490576 123 456 12% /\n";
    expect(parseDfMountPath(out)).toBe("/");
  });

  it("keeps spaces in the mount path", () => {
    const out =
      "Filesystem 512-blocks Used Available Capacity Mounted on\n/dev/disk4s2 976490576 123 456 5% /Volumes/My Photo Drive\n";
    expect(parseDfMountPath(out)).toBe("/Volumes/My Photo Drive");
  });

  it("handles a filesystem name with spaces", () => {
    const out =
      "Filesystem 512-blocks Used Available Capacity Mounted on\nmap auto_home 0 0 0 100% /System/Volumes/Data/home\n";
    expect(parseDfMountPath(out)).toBe("/System/Volumes/Data/home");
  });

  it("reads macOS's startup disk data as the startup disk", () => {
    const out =
      "Filesystem 512-blocks Used Available Capacity Mounted on\n/dev/disk3s5 1942700360 1205329896 712213040 63% /System/Volumes/Data\n";
    expect(parseDfMountPath(out)).toBe("/");
  });

  it("falls back to / on unexpected output", () => {
    expect(parseDfMountPath("garbage")).toBe("/");
  });
});

describe("parseFindmntRaw", () => {
  it("decodes the escapes findmnt puts in a mount path", () => {
    const out = "/ 1111-aaaa\n/proc \n/media/u/My\\x20Passport 2222-bbbb\n/media/u/Caf\\xc3\\xa9 3333-cccc\n";
    expect(parseFindmntRaw(out)).toEqual([
      { mountPath: "/", platformVolumeId: "1111-aaaa" },
      { mountPath: "/media/u/My Passport", platformVolumeId: "2222-bbbb" },
      { mountPath: "/media/u/Café", platformVolumeId: "3333-cccc" },
    ]);
  });
});
