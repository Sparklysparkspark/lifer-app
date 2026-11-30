// A video's capture time: DateTimeOriginal when it has one, else its own creation dates, which is
// where phones, GoPro, Sony and Canon write it. Photos never fall back.
import { ExifDateTime } from "exiftool-vendored";
import { describe, expect, it } from "vitest";
import { captureTimeFromTags } from "./exif.js";

const iso = (s: string) => ExifDateTime.fromISO(s)!;

describe("captureTimeFromTags for video", () => {
  it("reads a phone's CreationDate with its offset", () => {
    const time = captureTimeFromTags({
      MIMEType: "video/quicktime",
      CreationDate: iso("2024-04-13T19:03:00+02:00"),
      CreateDate: iso("2024-04-13T17:03:00Z"),
      GPSLatitude: 45.1,
    });
    expect(time?.wallClock).toBe("2024-04-13T19:03:00");
    expect(time?.takenAt.toISOString()).toBe("2024-04-13T17:03:00.000Z");
    expect(time?.zoned).toBe(true);
  });

  it("takes a bare UTC CreateDate as the camera's clock, with no zone", () => {
    const time = captureTimeFromTags({ MIMEType: "video/mp4", CreateDate: iso("2019-11-18T15:41:25Z") });
    expect(time?.wallClock).toBe("2019-11-18T15:41:25");
    expect(time?.zoned).toBe(false);
  });

  it("reads an MXF clip's CreateDate", () => {
    const time = captureTimeFromTags({ MIMEType: "application/mxf", CreateDate: iso("2017-02-17T06:48:17") });
    expect(time?.wallClock).toBe("2017-02-17T06:48:17");
  });

  it("prefers DateTimeOriginal, and never falls back for a photo", () => {
    const tags = { DateTimeOriginal: iso("2020-01-01T10:00:00"), CreateDate: iso("2021-01-01T10:00:00Z") };
    expect(captureTimeFromTags({ ...tags, MIMEType: "video/mp4" })?.wallClock).toBe("2020-01-01T10:00:00");
    expect(captureTimeFromTags({ MIMEType: "image/jpeg", CreateDate: iso("2021-01-01T10:00:00Z") })).toBeNull();
  });
});
