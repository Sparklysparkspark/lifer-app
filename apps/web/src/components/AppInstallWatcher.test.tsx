// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const app = { id: "com.example.offer", name: "Example" };
const KEY = "EXAMPLE-K1-ABCD";
let stored: Record<string, { key: string | null }> = {};
let plat = "mac";
const invoke = vi.fn(async (cmd: string, args?: { appId?: string }) => {
  if (cmd === "plugin_handoffs") return stored;
  if (cmd === "plugin_handoff_clear") delete stored[args!.appId!];
  return undefined;
});
const plugins = vi.fn();
const detect = vi.fn();
const openInstalled = vi.fn();
const request = vi.fn();
const start = vi.fn();

vi.mock("../lib/tauri", () => ({ tauriInvoke: () => invoke }));
vi.mock("../lib/platform", () => ({
  get platform() {
    return plat;
  },
}));
vi.mock("../lib/plugins", () => ({
  usePlugins: () => plugins(),
  pluginPath: (id: string) => `/apps/${id}`,
  startPlugin: (id: string) => start(id),
  setStartedPlugin: () => undefined,
}));
vi.mock("../lib/pluginHost", async (importOriginal) => ({
  HostRequestError: (await importOriginal<typeof import("../lib/pluginHost")>()).HostRequestError,
  requestFromPlugin: (...a: unknown[]) => request(...a),
}));
vi.mock("../lib/suggestedApps", () => ({
  SUGGESTED_APPS: [app],
  detectInstalled: (id: string) => detect(id),
  openInstalled: (id: string) => openInstalled(id),
}));

const { default: AppInstallWatcher } = await import("./AppInstallWatcher");
const { ToastContext } = await import("../hooks/useToast");
const handoff = await import("../lib/appHandoff");
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };

const mount = () =>
  render(
    <ToastContext.Provider value={toast}>
      <MemoryRouter>
        <AppInstallWatcher />
      </MemoryRouter>
    </ToastContext.Provider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  plat = "mac";
  plugins.mockReturnValue([]);
  detect.mockResolvedValue(null);
  openInstalled.mockResolvedValue(undefined);
  start.mockResolvedValue({ pageUrl: "http://127.0.0.1:1/", pageToken: "t", origin: "http://127.0.0.1:1" });
});
afterEach(async () => {
  cleanup();
  // Empty the shared store between tests.
  for (const id of Object.keys(stored)) await handoff.handoffDone(id);
  stored = {};
});

describe("AppInstallWatcher", () => {
  it("hands a kept key to the app once it connects, after Lifer restarted", async () => {
    stored = { [app.id]: { key: KEY } };
    request.mockResolvedValue({ ok: true, name: "Ada" });
    const view = mount();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("plugin_handoffs", {}));
    expect(request).not.toHaveBeenCalled();
    plugins.mockReturnValue([{ id: app.id }]);
    view.rerender(
      <ToastContext.Provider value={toast}>
        <MemoryRouter>
          <AppInstallWatcher />
        </MemoryRouter>
      </ToastContext.Provider>,
    );
    await waitFor(() => expect(request).toHaveBeenCalledWith(app.id, "licence.activate", { key: KEY }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Example is activated for Ada"));
    expect(stored).toEqual({});
  });

  it("opens a copy installed on its own so it connects, then hands the key over", async () => {
    stored = { [app.id]: { key: KEY } };
    detect.mockResolvedValue("/Applications/Example.app/Contents/MacOS/example");
    request.mockResolvedValue({ ok: true, name: "Ada" });
    const view = mount();
    await waitFor(() => expect(openInstalled).toHaveBeenCalledWith(app.id));
    plugins.mockReturnValue([{ id: app.id }]);
    view.rerender(
      <ToastContext.Provider value={toast}>
        <MemoryRouter>
          <AppInstallWatcher />
        </MemoryRouter>
      </ToastContext.Provider>,
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Example is activated for Ada"));
    expect(openInstalled).toHaveBeenCalledTimes(1);
  });

  it("on Windows offers to copy the key, and forgets it once copied", async () => {
    plat = "windows";
    stored = { [app.id]: { key: KEY } };
    detect.mockResolvedValue("C:/Users/me/AppData/Local/Example/example.exe");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    mount();
    await waitFor(() => expect(toast.show).toHaveBeenCalled());
    const [message, options] = toast.show.mock.calls[0];
    expect(message).toBe("Example is installed. Copy your licence key to paste it in Example.");
    expect(options.durationMs).toBeNull();
    await act(async () => options.actions[0].onClick());
    expect(writeText).toHaveBeenCalledWith(KEY);
    expect(openInstalled).toHaveBeenCalledWith(app.id);
    await waitFor(() => expect(stored).toEqual({}));
    expect(request).not.toHaveBeenCalled();
  });

  it("says when an app installed without a key is ready, once", async () => {
    stored = { [app.id]: { key: null } };
    detect.mockResolvedValue("/Applications/Example.app/Contents/MacOS/example");
    mount();
    await waitFor(() => expect(toast.show).toHaveBeenCalledTimes(1));
    expect(toast.show.mock.calls[0][0]).toBe("Example is installed");
    await waitFor(() => expect(stored).toEqual({}));
  });

  it("shows the app's own words when it refuses the key, and drops the key", async () => {
    stored = { [app.id]: { key: KEY } };
    plugins.mockReturnValue([{ id: app.id }]);
    request.mockResolvedValue({ ok: false, reason: "invalid", message: "That key isn't valid." });
    mount();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That key isn't valid."));
    await waitFor(() => expect(stored).toEqual({}));
  });
});
