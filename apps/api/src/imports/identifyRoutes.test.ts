import { describe, expect, it } from "vitest";
import { matchPhoto } from "./identifyRoutes.js";

const photo = (ref: string, takenAt: string | null) => ({
  ref,
  id: ref,
  taken_at: takenAt ? new Date(takenAt) : null,
  species_id: "s",
  identification_state: "confirmed",
  species_name: "Moose",
});

describe("matchPhoto", () => {
  const lifer = [
    photo("C:\\Photos\\2026\\IMG_1.CR3", "2026-05-01T12:00:00Z"),
    photo("/old/IMG_2.jpg", "2026-05-01T12:00:00Z"),
    photo("/a/IMG_3.jpg", "2026-05-01T12:00:00Z"),
    photo("/b/IMG_3.jpg", "2026-05-01T13:00:00Z"),
  ];

  it("matches the same path, whatever the slashes and case", () => {
    expect(matchPhoto(lifer, "c:/photos/2026/img_1.cr3", undefined)?.id).toBe(lifer[0].id);
  });

  it("matches a moved file by name within a day of its camera time", () => {
    expect(matchPhoto(lifer, "/new/IMG_2.jpg", "2026-05-01T05:00:00")?.id).toBe(lifer[1].id);
    expect(matchPhoto(lifer, "/new/IMG_2.jpg", "2026-05-03T05:00:00")).toBeNull();
    expect(matchPhoto(lifer, "/new/IMG_2.jpg", undefined)).toBeNull();
  });

  it("never guesses between two photos of the same name", () => {
    expect(matchPhoto(lifer, "/c/IMG_3.jpg", "2026-05-01T12:00:00")).toBeNull();
  });
});
