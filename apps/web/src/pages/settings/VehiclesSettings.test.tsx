// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A build that has the Vehicles page.
vi.mock("@lifer/shared", async (importOriginal) => {
  const shared = await importOriginal<typeof import("@lifer/shared")>();
  return { ...shared, BUILT_MODES: [...shared.BUILT_MODES, "vehicles"] };
});
const put = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: {
    put: (...a: unknown[]) => put(...a),
    get: vi.fn().mockResolvedValue({ running: false, catalogProgress: null }),
  },
}));
vi.mock("../../hooks/useModes", () => ({ useModes: () => ["wildlife", "vehicles"] }));
let settings = { vehicleKinds: ["car", "aircraft", "boat", "train"], vehiclePreset: "spotter" };
const setLocal = vi.fn((patch: Partial<typeof settings>) => (settings = { ...settings, ...patch }));
vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  setLocalSettings: vi.fn(),
  useSettings: () => ({ settings, setLocal }),
}));

const { default: VehiclesSettings } = await import("./VehiclesSettings");
const { default: ModesSettings } = await import("./ModesSettings");
const { ToastContext } = await import("../../hooks/useToast");
const { GROUPS } = await import("./groups");

beforeEach(() => {
  settings = { vehicleKinds: ["car", "aircraft", "boat", "train"], vehiclePreset: "spotter" };
  put.mockImplementation(async (_p: string, body: unknown) => body);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Settings > Vehicles", () => {
  it("shows only while Vehicles is on", () => {
    const g = GROUPS.find((x) => x.id === "vehicles")!;
    const ctx = { mode: "desktop" as const, isTauri: true, wildlife: true };
    expect(g.visible({ ...ctx, modes: ["wildlife"] })).toBe(false);
    expect(g.visible({ ...ctx, modes: ["wildlife", "vehicles"] })).toBe(true);
  });

  it("saves a changed kind and keeps one ticked", async () => {
    settings.vehicleKinds = ["car", "train"];
    render(<VehiclesSettings />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Trains" }));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/settings/vehicles", { vehicleKinds: ["car"], vehiclePreset: "spotter" }),
    );
    cleanup();
    settings.vehicleKinds = ["car"];
    render(<VehiclesSettings />);
    expect((screen.getByRole("checkbox", { name: "Road vehicles" }) as HTMLInputElement).disabled).toBe(true);
  });

  it("saves the preset and shows its line", async () => {
    render(<VehiclesSettings />);
    fireEvent.change(screen.getByRole("combobox", { name: "How you shoot" }), { target: { value: "motorsport" } });
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/settings/vehicles", expect.objectContaining({ vehiclePreset: "motorsport" })),
    );
  });

  it("gives Settings > Modes a Vehicles row", async () => {
    const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
    render(
      <ToastContext.Provider value={toast}>
        <ModesSettings />
      </ToastContext.Provider>,
    );
    expect(screen.getByRole("switch", { name: "Vehicles" })).toBeTruthy();
    expect(screen.getByText("Cars, aircraft, boats and trains")).toBeTruthy();
  });
});
