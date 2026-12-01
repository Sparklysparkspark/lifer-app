import { describe, expect, it } from "vitest";
import { borrowers, inatPhotoId } from "./fix-borrowed-main-photos.js";

const grebe = "https://inaturalist-open-data.s3.amazonaws.com/photos/556162413/medium.jpg";

describe("borrowed main photos", () => {
  it("flags only the species whose own taxon shows another photo", () => {
    const members = [
      { id: "g", name: "Podiceps cristatus", taxonId: 4208, url: grebe },
      { id: "o", name: "Bubo bubo", taxonId: 20059, url: grebe },
      { id: "u", name: "Unknown taxon", taxonId: 1, url: grebe },
    ];
    const photos = new Map<number, number | null>([
      [4208, 556162413],
      [20059, 1840610],
    ]);
    expect(borrowers(members, photos).map((m) => m.id)).toEqual(["o"]);
  });

  it("treats a Commons photo as borrowed even when the taxon has no photo", () => {
    const commons = "https://upload.wikimedia.org/wikipedia/commons/d/de/Spiza.png";
    const members = [{ id: "s", name: "Campylopterus duidae", taxonId: 6006, url: commons }];
    expect(borrowers(members, new Map([[6006, null]])).map((m) => m.id)).toEqual(["s"]);

    expect(inatPhotoId("https://upload.wikimedia.org/wikipedia/commons/d/de/Spiza.png")).toBeNull();
    expect(inatPhotoId(grebe)).toBe(556162413);
  });
});
