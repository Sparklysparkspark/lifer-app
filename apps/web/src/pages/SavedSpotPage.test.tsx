// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const start = vi.fn();
const spot = {
  id: "spot-1",
  name: "Kingfisher Pond",
  lat: 53.9,
  lon: -122.7,
  regionId: null,
  regionName: null,
  geoprivacy: "open",
  radiusM: 100,
  locality: "Prince George, British Columbia, Canada",
  localitySource: "gazetteer",
  notes: null,
  origin: "map",
  lastUsedAt: null,
  photoCount: 4,
};
let nearby: Record<string, number> = { "spot-1": 4 };

vi.mock("../hooks/useSavedSpots", () => ({
  useSavedSpots: () => ({ spots: [spot], nearby, reload: () => Promise.resolve() }),
  useLocationJob: () => ({ status: null, actionError: null, start }),
}));
vi.mock("../components/PointPickerMap", () => ({ default: () => <div data-testid="spot-map" /> }));
vi.mock("../components/map/MapPhotoPanel", () => ({
  default: ({ params }: { params: URLSearchParams }) => <output data-testid="panel">{params.toString()}</output>,
}));

const { default: SavedSpotPage } = await import("./SavedSpotPage");
afterEach(cleanup);

const renderAt = (id: string) =>
  render(
    <MemoryRouter initialEntries={[`/places/spots/${id}`]}>
      <Routes>
        <Route path="/places/spots/:id" element={<SavedSpotPage />} />
      </Routes>
    </MemoryRouter>,
  );

describe("SavedSpotPage", () => {
  it("shows the place's photos and the nearby ones, with filing them here", async () => {
    renderAt("spot-1");
    expect(await screen.findByTestId("spot-map")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Kingfisher Pond" })).toBeTruthy();
    expect(screen.getAllByTestId("panel").map((p) => p.textContent)).toEqual([
      "place=Kingfisher+Pond",
      "nearSpotId=spot-1",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "File 4 nearby photos here" }));
    expect(start).toHaveBeenCalledWith("/saved-spots/spot-1/apply", { nearby: true });
  });

  it("leaves out the nearby list when nothing is near", async () => {
    nearby = {};
    renderAt("spot-1");
    await screen.findByTestId("spot-map");
    expect(screen.getAllByTestId("panel")).toHaveLength(1);
  });

  it("says when the place is gone", () => {
    renderAt("other");
    expect(screen.getByText("This place was removed.")).toBeTruthy();
  });
});
