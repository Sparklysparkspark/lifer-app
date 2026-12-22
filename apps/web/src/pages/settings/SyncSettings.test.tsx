// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { idleJobStatus } from "@lifer/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SyncStatus } from "./syncStatusText";

let status: SyncStatus | null = null;
let preview: unknown = null;
const calls: [string, unknown][] = [];
vi.mock("../../lib/tauri", () => ({
  tauriInvoke: () => async (cmd: string, args?: unknown) => {
    calls.push([cmd, args]);
    return cmd.startsWith("preview_cache") ? preview : status;
  },
}));
const relink = vi.hoisted(() => ({ forget: vi.fn(async () => {}), ensure: vi.fn(async () => {}) }));
vi.mock("../../lib/desktopLink", () => ({ forgetDesktopLink: relink.forget, ensureDesktopLink: relink.ensure }));

const { default: SyncSettings } = await import("./SyncSettings");

const make = (over: Partial<SyncStatus> = {}): SyncStatus => ({
  linked: true,
  serverUrl: "http://nas:4000",
  unpushed: 0,
  waiting: { photos: 0, albums: 0, trips: 0 },
  serverChanged: false,
  derivative: "thumb",
  packs: idleJobStatus(),
  mirror: idleJobStatus(),
  push: idleJobStatus(),
  ...over,
});

afterEach(cleanup);

describe("SyncSettings", () => {
  it("shows photos and albums and trips as up to date when nothing waits", async () => {
    status = make();
    render(<SyncSettings onServer />);
    expect(await screen.findByText("Photos")).toBeTruthy();
    expect(screen.getByText("Albums and trips")).toBeTruthy();
    expect(screen.getAllByText("Up to date")).toHaveLength(2);
    expect(screen.queryByText(/It sends when the app connects/)).toBeNull();
  });

  it("counts 120,000 waiting changes with a plain reason", async () => {
    status = make({ unpushed: 120002, waiting: { photos: 120000, albums: 1, trips: 1 } });
    render(<SyncSettings onServer />);
    expect(await screen.findByText("120,000 changes waiting to sync")).toBeTruthy();
    expect(screen.getByText("2 changes waiting to sync")).toBeTruthy();
    expect(screen.getByText(/It sends when the app connects/)).toBeTruthy();
  });

  it("asks before starting over with a server that looks new", async () => {
    status = make({ serverChanged: true, unpushed: 5, waiting: { photos: 5, albums: 0, trips: 0 } });
    render(<SyncSettings onServer />);
    expect(await screen.findByRole("button", { name: "Send my library to it" })).toBeTruthy();
    expect(screen.getByText("Waiting for your answer below.")).toBeTruthy();
  });

  it("offers Sign in again when the server turned the app's key away, and makes a fresh key", async () => {
    status = make({ signInNeeded: true });
    render(<SyncSettings onServer />);
    expect(await screen.findByText("Sign in to the server again to keep syncing.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    // The refused key goes first, so the page knows to make a new one.
    await waitFor(() => expect(relink.ensure).toHaveBeenCalled());
    expect(relink.forget.mock.invocationCallOrder[0]).toBeLessThan(relink.ensure.mock.invocationCallOrder[0]);
  });

  it("shows nothing when this app isn't linked", async () => {
    status = make({ linked: false });
    const { container } = render(<SyncSettings onServer />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe("");
  });

  it("sets the preview size and space, and clears previews", async () => {
    status = make();
    preview = {
      size: "medium",
      limitMb: 5000,
      usedBytes: 1_234_000_000,
      clearing: false,
      limitsMb: [1000, 5000, 50000],
    };
    render(<SyncSettings onServer />);
    expect(await screen.findByText("1.2 GB used")).toBeTruthy();
    expect(screen.getByRole("option", { name: "Up to 50 GB" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Large" }));
    await waitFor(() => expect(calls).toContainEqual(["preview_cache_set", { size: "large" }]));
    fireEvent.change(screen.getByRole("combobox", { name: "Space for previews" }), { target: { value: "1000" } });
    await waitFor(() => expect(calls).toContainEqual(["preview_cache_set", { limitMb: 1000 }]));
    fireEvent.click(screen.getByRole("button", { name: "Clear previews" }));
    await waitFor(() => expect(calls.some(([cmd]) => cmd === "preview_cache_clear")).toBe(true));
    preview = null;
  });
});
