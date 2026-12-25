// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
}));
vi.mock("./PhonesSettings", () => ({ default: () => <p>Connect phone</p> }));
vi.mock("./ConnectedAppsSettings", () => ({ default: () => null }));

const { default: IntegrationsSettings } = await import("./IntegrationsSettings");
const { ConfirmContext } = await import("../../hooks/useConfirm");
const { ToastContext } = await import("../../hooks/useToast");
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };

function show() {
  render(
    <MemoryRouter>
      <ToastContext.Provider value={toast}>
        <ConfirmContext.Provider value={vi.fn().mockResolvedValue(true)}>
          <IntegrationsSettings />
        </ConfirmContext.Provider>
      </ToastContext.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  get.mockImplementation(async (path: string) => {
    if (path === "/inaturalist/status") return { available: false, connected: false, username: null };
    if (path === "/assistant/setup")
      return {
        available: true,
        download: false,
        command: "/Applications/Lifer.app/node",
        script: "/Applications/Lifer.app/mcp/lifer-mcp.mjs",
        url: "http://127.0.0.1:4310",
      };
    throw new Error(`unexpected GET ${path}`);
  });
  post.mockResolvedValue({ token: "lifer_abc123" });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("assistant setup on the desktop app", () => {
  it("makes the assistant's key and shows the config with the real paths", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Set up" }));
    await waitFor(() => expect(post).toHaveBeenCalled());
    // The server replaces the assistant's earlier key, so setting up again never piles them up.
    expect(post.mock.calls[0][0]).toBe("/assistant/key");
    await waitFor(() => expect(document.querySelector("pre")).not.toBeNull());
    const config = JSON.parse(document.querySelector("pre")?.textContent ?? "{}");
    expect(config.mcpServers.lifer).toEqual({
      command: "/Applications/Lifer.app/node",
      args: ["/Applications/Lifer.app/mcp/lifer-mcp.mjs"],
      env: { LIFER_URL: "http://127.0.0.1:4310", LIFER_API_KEY: "lifer_abc123" },
    });
  });

  it("links to the API keys page", async () => {
    show();
    expect((await screen.findByRole("link", { name: /API keys/ })).getAttribute("href")).toBe("/settings/api-keys");
  });
});

describe("assistant setup on a server", () => {
  it("offers the assistant file to download and fills in this server and the key", async () => {
    get.mockImplementation(async (path: string) => {
      if (path === "/inaturalist/status") return { available: false, connected: false, username: null };
      return { available: false, download: true, command: null, script: null, url: null };
    });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Set up" }));
    expect(await screen.findByRole("button", { name: "Download" })).toBeTruthy();
    const config = JSON.parse(document.querySelector("pre")?.textContent ?? "{}");
    expect(config.mcpServers.lifer).toEqual({
      command: "node",
      args: ["/path/to/lifer-mcp.mjs"],
      env: { LIFER_URL: window.location.origin, LIFER_API_KEY: "lifer_abc123" },
    });
  });

  it("hides setup when there's no assistant file to hand out", async () => {
    get.mockImplementation(async (path: string) => {
      if (path === "/inaturalist/status") return { available: false, connected: false, username: null };
      return { available: false, download: false, command: null, script: null, url: null };
    });
    show();
    await waitFor(() => expect(get).toHaveBeenCalledWith("/assistant/setup"));
    await screen.findByRole("link", { name: /API keys/ });
    expect(screen.queryByRole("button", { name: "Set up" })).toBeNull();
  });
});

describe("iNaturalist under Integrations", () => {
  it("signs in with the same flow as the iNaturalist page", async () => {
    get.mockImplementation(async (path: string) => {
      if (path === "/inaturalist/status") return { available: true, connected: false, username: null };
      return { available: false, download: false, command: null, script: null, url: null };
    });
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    post.mockResolvedValueOnce({ authorizeUrl: "https://www.inaturalist.org/oauth/authorize?x=1" });
    show();
    // The status is shared and cached; focus re-reads it, as after signing in on iNaturalist's site.
    fireEvent(window, new Event("focus"));
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Finish signing in on iNaturalist, then come back to Lifer.")).toBeTruthy();
    expect(post).toHaveBeenCalledWith("/inaturalist/connect");
    open.mockRestore();
  });
});

describe("phone pairing", () => {
  afterEach(() => delete (window as { __LIFER_APP__?: string }).__LIFER_APP__);

  it("shows in Lifer and in Beaver whatever the modes", async () => {
    show();
    expect(await screen.findByText("Connect phone")).toBeTruthy();
    cleanup();
    (window as { __LIFER_APP__?: string }).__LIFER_APP__ = "beaver";
    show();
    expect(await screen.findByText("Connect phone")).toBeTruthy();
  });
});
