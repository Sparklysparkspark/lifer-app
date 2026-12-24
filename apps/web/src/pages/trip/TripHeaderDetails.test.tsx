// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TripDetail } from "./types";

let modes = ["wildlife"];
vi.mock("../../hooks/useModes", () => ({ useModes: () => modes }));

const { default: TripHeaderDetails } = await import("./TripHeaderDetails");

const trip = { sourceFolder: "/Cards/Lake trip", destinationFolder: "/Library/Lake trip", description: null };

function renderHeader() {
  return render(
    <TripHeaderDetails
      trip={trip as unknown as TripDetail}
      photoCount={3}
      summary={null}
      onRelocate={() => {}}
      onSaveDescription={() => {}}
    />,
  );
}

describe("TripHeaderDetails", () => {
  it("names the folder Wildlife's with only Wildlife on, and every photo's with General on too", () => {
    const { unmount } = renderHeader();
    expect(screen.getByText("Wildlife saved to:")).toBeTruthy();
    unmount();
    modes = ["wildlife", "general"];
    renderHeader();
    expect(screen.getByText("Photos saved to:")).toBeTruthy();
    modes = ["wildlife"];
  });
});
