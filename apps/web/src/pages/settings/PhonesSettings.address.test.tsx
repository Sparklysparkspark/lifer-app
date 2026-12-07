// @vitest-environment jsdom
// The page is open on localhost (jsdom's default address), which a phone can never reach.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), delete: vi.fn() },
}));
vi.mock("../../hooks/useDeploymentMode", () => ({ useDeploymentMode: () => "server" }));
vi.mock("../../lib/tauri", () => ({ tauriInvoke: () => null }));

const { default: PhonesSettings } = await import("./PhonesSettings");
const { unreachableFromPhone } = await import("../../lib/privateHost");
const { ConfirmContext } = await import("../../hooks/useConfirm");
const { ToastContext } = await import("../../hooks/useToast");
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
const QR = "Pairing code to scan with Lifer on your phone";

async function openPairing() {
  get.mockResolvedValue({ devices: [] });
  render(
    <ToastContext.Provider value={toast}>
      <ConfirmContext.Provider value={vi.fn()}>
        <PhonesSettings />
      </ConfirmContext.Provider>
    </ToastContext.Provider>,
  );
  await screen.findByText("No phone is paired yet.");
  fireEvent.click(screen.getByRole("button", { name: "Connect a phone" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  post.mockResolvedValue({
    code: "482913",
    payload: '{"v":1}',
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
  });
});
afterEach(() => {
  cleanup();
  delete window.liferSetup;
});

describe("pairing from a page a phone can't reach", () => {
  it("knows which addresses only mean this computer", () => {
    for (const host of ["localhost", "app.localhost", "127.0.0.1", "127.1.2.3", "[::1]", "0.0.0.0"])
      expect(unreachableFromPhone(host)).toBe(true);
    for (const host of ["192.168.1.20", "nas.local", "lifer.example.com", "lifer"])
      expect(unreachableFromPhone(host)).toBe(false);
  });

  it("warns, shows no QR that would fail, and keeps the digits for typing on the phone", async () => {
    await openPairing();
    expect(await screen.findByText(/Your phone can't reach localhost:3000/)).toBeTruthy();
    expect(screen.getByText(/Open Lifer by this computer's network address/)).toBeTruthy();
    await waitFor(() => expect(screen.getByLabelText("Code 4 8 2 9 1 3")).toBeTruthy());
    expect(screen.queryByAltText(QR)).toBeNull();
  });

  it("offers the addresses Lifer knows, puts the chosen one first, and makes a new code on a change", async () => {
    window.liferSetup = {
      getConfig: async () => ({
        mode: "remote",
        localUrl: "http://192.168.1.20:3000",
        externalUrls: ["https://lifer.example.com", "http://localhost:3000"],
      }),
      currentNetworkInfo: async () => ({ localIp: "192.168.1.20", wifiName: null }),
    } as unknown as NonNullable<typeof window.liferSetup>;
    await openPairing();
    const picker = (await screen.findByRole("combobox", {
      name: "Address your phone connects to",
    })) as HTMLSelectElement;
    expect([...picker.options].map((o) => o.value)).toEqual(["http://192.168.1.20:3000", "https://lifer.example.com"]);
    await screen.findByAltText(QR);
    expect(post).toHaveBeenLastCalledWith("/companion/v1/pair-codes", {
      addresses: ["http://192.168.1.20:3000", "https://lifer.example.com"],
      certSha256: undefined,
    });
    fireEvent.change(picker, { target: { value: "https://lifer.example.com" } });
    await waitFor(() =>
      expect(post).toHaveBeenLastCalledWith("/companion/v1/pair-codes", {
        addresses: ["https://lifer.example.com", "http://192.168.1.20:3000"],
        certSha256: undefined,
      }),
    );
  });

  it("says the phone app isn't in the stores yet", async () => {
    await openPairing();
    expect(await screen.findByText(/isn't in the app stores yet/)).toBeTruthy();
  });
});
