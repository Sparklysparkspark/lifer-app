// When and where a picked photo was taken, from the picker's EXIF: iOS nests it ("{Exif}", "{GPS}"),
// Android flattens it. The time is the camera's local clock read as UTC, as the hub reads it.
import type { PhotoMeta } from "./offlineId";

type Exif = Record<string, unknown> | null | undefined;

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

function takenAt(text: unknown): Date | null {
  const m = typeof text === "string" ? /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(text) : null;
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  return Number.isNaN(d.getTime()) ? null : d;
}

function coord(value: unknown, ref: unknown, negative: string): number | null {
  const v = num(value);
  if (v === null) return null;
  return typeof ref === "string" && ref.toUpperCase().startsWith(negative) ? -Math.abs(v) : v;
}

export function photoMeta(exif: Exif): PhotoMeta {
  const e = (exif ?? {}) as Record<string, unknown>;
  const ex = (e["{Exif}"] ?? {}) as Record<string, unknown>;
  const gps = (e["{GPS}"] ?? {}) as Record<string, unknown>;
  const lat = coord(gps.Latitude ?? e.GPSLatitude, gps.LatitudeRef ?? e.GPSLatitudeRef, "S");
  const lon = coord(gps.Longitude ?? e.GPSLongitude, gps.LongitudeRef ?? e.GPSLongitudeRef, "W");
  const ok = lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat !== 0 || lon !== 0);
  return {
    takenAt: takenAt(ex.DateTimeOriginal ?? e.DateTimeOriginal ?? e.DateTime),
    lat: ok ? lat : null,
    lon: ok ? lon : null,
  };
}
