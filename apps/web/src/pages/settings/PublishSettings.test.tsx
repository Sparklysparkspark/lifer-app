// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: {
    get: (...a: unknown[]) => get(...a),
    post: (...a: unknown[]) => post(...a),
    patch: (...a: unknown[]) => patch(...a),
  },
}));
vi.mock("../../hooks/useModes", () => ({ useModes: () => ["wildlife", "general"] }));
vi.mock("../../hooks/useDeploymentMode", () => ({ useDeploymentMode: () => "desktop", useIsTauri: () => false }));
let mac = false;
vi.mock("../../lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/platform")>()),
  get isMac() {
    return mac;
  },
}));

const { default: PublishSettings } = await import("./PublishSettings");
const { GROUPS } = await import("./groups");
const { ConfirmContext } = await import("../../hooks/useConfirm");

const counts = { toSend: 12, alreadyThere: 0, noEdit: 0, sensitive: 0, waiting: 0, sent: 0, failed: 0 };
const folder = {
  id: "d1",
  kind: "folder",
  name: "Family drive",
  config: { path: "/Volumes/nas/photos", layout: "library" },
  rule: { modes: null, albumIds: [], minRating: null },
  hideSensitive: true,
  retireReplaced: false,
  paused: false,
  confirmedAt: null,
  lastRunAt: null,
  lastState: "idle",
  lastReason: null,
  lastCounts: null,
  running: false,
};
const idle = { running: false, dryRun: false, counts, phase: null };
let destinations: unknown[];

function show() {
  render(
    <ConfirmContext.Provider value={async () => true}>
      <PublishSettings />
    </ConfirmContext.Provider>,
  );
}

beforeEach(() => {
  mac = false;
  destinations = [];
  get.mockImplementation(async (url: string) => {
    if (url === "/publish/destinations") return { destinations };
    if (url.endsWith("/status")) return idle;
    if (url === "/albums") return { albums: [] };
    return {};
  });
  post.mockResolvedValue({ started: true });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Settings > Publish", () => {
  it("is absent in Lifer and on a Wildlife-only server", () => {
    const g = GROUPS.find((x) => x.id === "publish")!;
    expect(g.visible({ mode: "desktop", isTauri: true, wildlife: true, modes: ["wildlife"] })).toBe(false);
    expect(g.visible({ mode: "server", isTauri: false, wildlife: true, modes: ["wildlife"] })).toBe(false);
    expect(g.visible({ mode: "server", isTauri: false, wildlife: true, modes: ["wildlife", "general"] })).toBe(true);
  });

  it("offers Apple Photos only on a Mac", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Add destination" }));
    expect(screen.queryByRole("button", { name: "Apple Photos" })).toBeNull();
    cleanup();
    mac = true;
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Add destination" }));
    expect(screen.getByRole("button", { name: "Apple Photos" })).toBeTruthy();
  });

  it("sends nothing from the row before the preview is accepted", async () => {
    destinations = [folder];
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Publish now" }));
    expect(post).not.toHaveBeenCalledWith("/publish/destinations/d1/run", expect.anything());
    expect(await screen.findByRole("button", { name: "Check what will be sent" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
  });

  it("shows the counts after a check, and Publish confirms them", async () => {
    destinations = [folder];
    let polls = 0;
    get.mockImplementation(async (url: string) => {
      if (url === "/publish/destinations") return { destinations };
      if (url.endsWith("/status")) return polls++ > 0 ? { ...idle, dryRun: true } : idle;
      return { albums: [] };
    });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Publish now" }));
    fireEvent.click(await screen.findByRole("button", { name: "Check what will be sent" }));
    expect(await screen.findByText("12 photos to send")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/publish/destinations/d1/confirm", {}));
  });

  it("asks for a new check when a change took the confirmation away", async () => {
    destinations = [{ ...folder, confirmedAt: null, lastRunAt: "2026-12-01T10:00:00Z" }];
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Publish now" }));
    expect(await screen.findAllByText(/Check it again/)).not.toHaveLength(0);
  });

  it("runs a confirmed destination from its row", async () => {
    destinations = [
      { ...folder, confirmedAt: "2026-12-01T10:00:00Z", lastCounts: { ...counts, sent: 2140, waiting: 3 } },
    ];
    show();
    expect(await screen.findByText("2,140 sent, 3 waiting for the server")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Publish now" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/publish/destinations/d1/run", {}));
  });
});
