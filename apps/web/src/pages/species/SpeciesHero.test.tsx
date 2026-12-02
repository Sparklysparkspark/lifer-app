// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import "../../i18n";
import SpeciesHero from "./SpeciesHero";
import type { SpeciesDetail } from "./types";

afterEach(cleanup);

const KEY = "0123456789abcdef0123456789abcdef";
const detail = (sound: boolean) =>
  ({
    species: {
      id: "s1",
      common_name: "Steller's Jay",
      scientific_name: "Cyanocitta stelleri",
      reference_photo_url: null,
    },
    userSpecies: { cover_photo_id: "p1", cover_clip_sound: sound, cover_clip_key: KEY },
    referencePhotos: [],
    captures: [{ id: "c1", photo_id: "p1", photo_kind: "video", original_kind: "video" }],
  }) as unknown as SpeciesDetail;

describe("SpeciesHero video cover sound", () => {
  it("plays the loop with sound only on a press of the speaker button, and stops on another", () => {
    const { container } = render(<SpeciesHero detail={detail(true)} onOpenPhoto={() => {}} />);
    expect(container.querySelector("video")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Play with sound" }));
    const video = container.querySelector("video")!;
    expect(video.getAttribute("src")).toBe(`/api/cover-clips/${KEY}/video`);
    expect(video.muted).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Stop sound" }));
    expect(container.querySelector("video")).toBeNull();
  });

  it("has no speaker button when the cover didn't keep its sound", () => {
    render(<SpeciesHero detail={detail(false)} onOpenPhoto={() => {}} />);
    expect(screen.queryByRole("button", { name: "Play with sound" })).toBeNull();
  });
});
