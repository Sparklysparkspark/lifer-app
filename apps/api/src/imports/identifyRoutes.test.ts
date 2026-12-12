import { describe, expect, it } from "vitest";
import { matchPhoto, photoIndex } from "./identifyRoutes.js";

const photo = (ref: string, takenAt: string | null, hash = ref) => ({
  ref,
  id: ref,
  content_hash: hash,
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
    photo("/a/IMG_4.jpg", "2026-05-01T12:00:00Z", "same"),
    photo("/b/IMG_4.jpg", "2026-05-01T12:00:00Z", "same"),
  ];
  const index = photoIndex(lifer);

  it("matches the same path, whatever the slashes and case", () => {
    expect(matchPhoto(index, "c:/photos/2026/img_1.cr3")?.id).toBe(lifer[0].id);
  });

  it("matches a moved file by name within a day of its camera time", () => {
    expect(matchPhoto(index, "/new/IMG_2.jpg", "2026-05-01T05:00:00")?.id).toBe(lifer[1].id);
    expect(matchPhoto(index, "/new/IMG_2.jpg", "2026-05-03T05:00:00")).toBeNull();
    expect(matchPhoto(index, "/new/IMG_2.jpg")).toBeNull();
  });

  it("never guesses between two different photos of the same name", () => {
    expect(matchPhoto(index, "/c/IMG_3.jpg", "2026-05-01T12:00:00")).toBeNull();
  });

  it("matches a photo Lifer holds twice with the same content, as the catalogue import does", () => {
    expect(matchPhoto(index, "/c/IMG_4.jpg", "2026-05-01T12:00:00")?.id).toBe(lifer[4].id);
  });
});
