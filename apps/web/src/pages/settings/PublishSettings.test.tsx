// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
const del = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: {
    get: (...a: unknown[]) => get(...a),
    post: (...a: unknown[]) => post(...a),
    patch: (...a: unknown[]) => patch(...a),
    delete: (...a: unknown[]) => del(...a),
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

type Confirm = Parameters<typeof ConfirmContext.Provider>[0]["value"];
function show(confirm: Confirm = async () => true) {
  render(
    <ConfirmContext.Provider value={confirm}>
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

  it("an Immich link it couldn't check is unknown, not unlinked", async () => {
    let fail = true;
    get.mockImplementation(async (url: string) => {
      if (url === "/publish/destinations") return { destinations };
      if (url === "/immich/status") {
        if (fail) throw new TypeError("Failed to fetch");
        return { linked: false };
      }
      return { albums: [] };
    });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Add destination" }));
    fireEvent.click(screen.getByRole("button", { name: "Immich" }));
    // Offline: the shared offline words, with a way to ask again.
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText("Link your Immich server first.")).toBeNull();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Link your Immich server first.")).toBeTruthy();
    expect(screen.getByText(/adds photos and albums to Immich/)).toBeTruthy();
  });

  it("removing Apple Photos keeps its copies unless asked to delete them", async () => {
    const photos = { ...folder, id: "p1", kind: "applePhotos", name: "Photos", config: {}, keptBytes: 5_000_000 };
    for (const tick of [false, true]) {
      destinations = [photos];
      show(async (opts) => {
        // Out of the click's act scope, so the message renders now.
        await new Promise((r) => setTimeout(r, 0));
        render(<>{opts.message}</>);
        if (tick) fireEvent.click(screen.getByRole("checkbox", { name: /Also delete the copies/ }));
        return true;
      });
      fireEvent.click(await screen.findByRole("button", { name: "Photos" }));
      expect(screen.getByText("Copies kept for Photos")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Remove destination" }));
      await waitFor(() => expect(del).toHaveBeenCalledWith(`/publish/destinations/p1${tick ? "?freeCopies=1" : ""}`));
      cleanup();
      del.mockClear();
    }
  });
});
