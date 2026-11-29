import { describe, expect, it } from "vitest";
import { bestPhotoBySpecies } from "./photoSetSpecies.js";

const photo = (photo_id: string, quality_rating: number | null) => ({ species_id: "s", photo_id, quality_rating });

describe("bestPhotoBySpecies", () => {
  it("takes the highest rated, then an edited photo over a RAW, then the first", () => {
    expect(bestPhotoBySpecies([photo("raw", 3), photo("edit", 3)], new Set(["edit"])).get("s")).toBe("edit");
    expect(bestPhotoBySpecies([photo("edit", 2), photo("raw", 4)], new Set(["edit"])).get("s")).toBe("raw");
    expect(bestPhotoBySpecies([photo("a", null), photo("b", null)]).get("s")).toBe("a");
  });
});
