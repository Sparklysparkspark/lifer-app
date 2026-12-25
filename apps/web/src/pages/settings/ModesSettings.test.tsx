// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const put = vi.fn();
const get = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { put: (...a: unknown[]) => put(...a), get: (...a: unknown[]) => get(...a) },
}));
let modes = ["wildlife", "general"];
vi.mock("../../hooks/useModes", () => ({ useModes: () => modes }));
vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  setLocalSettings: vi.fn(),
}));

const { default: ModesSettings } = await import("./ModesSettings");
const { ToastContext } = await import("../../hooks/useToast");
const { GROUPS } = await import("./groups");
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };

function show() {
  render(
    <ToastContext.Provider value={toast}>
      <ModesSettings />
    </ToastContext.Provider>,
  );
}

beforeEach(() => {
  modes = ["wildlife", "general"];
  put.mockImplementation(async (_p: string, body: { modes: string[] }) => body);
  get.mockResolvedValue({ running: false, catalogProgress: null });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ModesSettings", () => {
  it("turns a mode off once, and Undo puts it back", async () => {
    show();
    fireEvent.click(screen.getByRole("switch", { name: "General" }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put).toHaveBeenCalledWith("/settings/modes", { modes: ["wildlife"] });
    await waitFor(() => expect(toast.show).toHaveBeenCalled());
    toast.show.mock.calls[0][1].actions[0].onClick();
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    expect(put).toHaveBeenLastCalledWith("/settings/modes", { modes: ["wildlife", "general"] });
  });

  it("turns a mode on", async () => {
    modes = ["general"];
    show();
    fireEvent.click(screen.getByRole("switch", { name: "Wildlife" }));
    await waitFor(() => expect(put).toHaveBeenCalledWith("/settings/modes", { modes: ["general", "wildlife"] }));
  });

  it("offers Sports, and turning it off keeps its photos with Undo", async () => {
    modes = ["general", "sports"];
    show();
    expect(screen.getByText("Games and meets, filed by event, with teams and players")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Sports" }));
    await waitFor(() => expect(put).toHaveBeenCalledWith("/settings/modes", { modes: ["general"] }));
    await waitFor(() =>
      expect(toast.show).toHaveBeenCalledWith("Sports is off. Its photos are kept.", expect.anything()),
    );
  });

  it("won't switch off the last mode", () => {
    modes = ["general"];
    show();
    expect((screen.getByRole("switch", { name: "General" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("is hidden in Lifer and on a server with only Wildlife", () => {
    const g = GROUPS.find((x) => x.id === "modes")!;
    expect(g.visible({ mode: "desktop", isTauri: true, wildlife: true, modes: ["wildlife"] })).toBe(false);
    expect(g.visible({ mode: "server", isTauri: false, wildlife: true, modes: ["wildlife"] })).toBe(false);
    expect(g.visible({ mode: "server", isTauri: false, wildlife: true, modes: ["wildlife", "general"] })).toBe(true);
  });
});
