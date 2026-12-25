// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a) },
}));

const build = vi.fn(() => "lifer");
vi.mock("../../lib/appBuild", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/appBuild")>()),
  appBuild: () => build(),
}));

const { OtherModesRow } = await import("./LibrarySettings");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Settings > Library > other modes line", () => {
  it("renders nothing when no photos are in other modes", async () => {
    get.mockResolvedValue({ photos: 5, albums: 0, trips: 0, otherModes: 0 });
    const { container } = render(<OtherModesRow />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });

  it("says how many are kept", async () => {
    get.mockResolvedValue({ photos: 5, albums: 0, trips: 0, otherModes: 312 });
    render(<OtherModesRow />);
    expect(await screen.findByText("312 photos in other modes are kept. Open them in Beaver.")).toBeTruthy();
  });

  it("stays out of Beaver, which opens every mode", () => {
    build.mockReturnValue("beaver");
    const { container } = render(<OtherModesRow />);
    expect(get).not.toHaveBeenCalled();
    expect(container.innerHTML).toBe("");
  });
});
