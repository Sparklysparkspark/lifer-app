import { describe, expect, it } from "vitest";
import { photoMeta } from "./photoMeta";

describe("photo EXIF", () => {
  it("reads iOS's nested time and place, south and west negative", () => {
    expect(
      photoMeta({
        "{Exif}": { DateTimeOriginal: "2026:06:14 08:30:00" },
        "{GPS}": { Latitude: 49.2, LatitudeRef: "S", Longitude: 123.1, LongitudeRef: "W" },
      }),
    ).toEqual({ takenAt: new Date("2026-06-14T08:30:00Z"), lat: -49.2, lon: -123.1 });
  });

  it("reads Android's flat tags", () => {
    expect(photoMeta({ DateTimeOriginal: "2025:01:02 03:04:05", GPSLatitude: "51.5", GPSLongitude: -0.1 })).toEqual({
      takenAt: new Date("2025-01-02T03:04:05Z"),
      lat: 51.5,
      lon: -0.1,
    });
  });

  it("no EXIF, a broken time or a 0,0 fix is unknown", () => {
    expect(photoMeta(null)).toEqual({ takenAt: null, lat: null, lon: null });
    expect(photoMeta({ DateTimeOriginal: "soon", GPSLatitude: 0, GPSLongitude: 0 })).toEqual({
      takenAt: null,
      lat: null,
      lon: null,
    });
    expect(photoMeta({ GPSLatitude: 95, GPSLongitude: 10 }).lat).toBeNull();
  });
});
