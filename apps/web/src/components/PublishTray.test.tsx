// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: vi.fn() },
}));
vi.mock("../hooks/useModes", () => ({ useModes: () => ["wildlife", "general"] }));
vi.mock("../hooks/useDeploymentMode", () => ({ useDeploymentMode: () => "server" }));

const { default: PublishTray, usePublishShownInPage } = await import("./PublishTray");

const sending = { running: true, dryRun: false, phase: "sending", processed: 3, total: null, error: null };
let status: object;

beforeEach(() => {
  status = sending;
  get.mockImplementation(async (url: string) => {
    if (url === "/publish/destinations")
      return {
        destinations: [
          { id: "d1", name: "Archive A", running: true },
          { id: "d2", name: "Family Trips", running: false },
        ],
      };
    return status;
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function Page() {
  usePublishShownInPage();
  return null;
}

describe("PublishTray", () => {
  it("shows a run that is sending, by destination", async () => {
    render(<PublishTray />);
    expect(await screen.findByRole("status", { name: "Publishing to Archive A" })).toBeTruthy();
    expect(screen.queryByText("Publishing to Family Trips")).toBeNull();
  });

  it("leaves a preview to its panel", async () => {
    status = { ...sending, dryRun: true, phase: "counting" };
    render(<PublishTray />);
    await vi.waitFor(() => expect(get).toHaveBeenCalledWith("/publish/destinations/d1/status"));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("stays quiet while Settings > Publish shows the runs", async () => {
    const { rerender } = render(<PublishTray />);
    expect(await screen.findByRole("status")).toBeTruthy();
    rerender(
      <>
        <Page />
        <PublishTray />
      </>,
    );
    await vi.waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  });
});
