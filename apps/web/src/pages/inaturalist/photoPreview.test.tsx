import { describe, expect, it } from "vitest";
import { previewSlides } from "./photoPreview";

describe("previewSlides", () => {
  it("names the library photo behind each slide, so the viewer offers its controls", () => {
    const slides = previewSlides(
      [
        { kind: "local", photoId: "p1" },
        { kind: "inat", observationId: "o1", photoId: "i1" },
      ],
      "Robin",
    );
    expect(slides).toEqual([
      { url: "/api/photos/p1/display", caption: "Robin", libraryPhotoId: "p1" },
      { url: "/api/inaturalist/observations/o1/photos/i1", caption: "Robin" },
    ]);
  });
});
