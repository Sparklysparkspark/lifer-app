// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const app = {
  id: "com.example.offer",
  name: "Example",
  description: "Does a thing.",
  publisher: "Example Co",
  homepage: "https://example.com",
  label: "Example",
  icon: "M0 0h1v1z",
};
const live = { host: "dl.example.com", pending: false };
const suggested = vi.fn();
const install = vi.fn();
const grant = vi.fn();
const installer = vi.fn();
const targetKey = vi.fn();
const setShow = vi.fn();
const open = vi.fn();
const detect = vi.fn();
const openStandalone = vi.fn();
const plugins = vi.fn();
const progress = vi.fn();
const start = vi.fn();
const request = vi.fn();
const attached = vi.fn();
const channel = vi.fn();
const liveChannel = vi.fn();
vi.mock("../lib/openExternal", () => ({ openExternal: (u: string) => open(u) }));
vi.mock("../lib/plugins", () => ({
  usePlugins: () => plugins(),
  pluginPath: (id: string) => `/apps/${id}`,
  startPlugin: (id: string) => start(id),
  setStartedPlugin: () => undefined,
}));
vi.mock("../lib/pluginHost", async (importOriginal) => ({
  HostRequestError: (await importOriginal<typeof import("../lib/pluginHost")>()).HostRequestError,
  requestFromPlugin: (...a: unknown[]) => request(...a),
  pluginHostAttached: () => attached(),
}));
vi.mock("../lib/suggestedApps", async (importOriginal) => ({
  installErrorKey: (await importOriginal<typeof import("../lib/suggestedApps")>()).installErrorKey,
  cleanLicenceKey: (await importOriginal<typeof import("../lib/suggestedApps")>()).cleanLicenceKey,
  daysLeft: (await importOriginal<typeof import("../lib/suggestedApps")>()).daysLeft,
  installedChannel: () => channel(),
  setInstalledChannel: () => undefined,
  liveChannel: () => liveChannel(),
  SUGGESTED_APPS: [app],
  detectInstalled: (id: string) => detect(id),
  openInstalled: (id: string) => openStandalone(id),
  useSuggestedApps: () => suggested(),
  setShowSuggestedApps: (on: boolean) => setShow(on),
  installerFor: () => installer(),
  isIntelMac: (t: string | null) => t === "darwin-x86_64",
  useTargetKey: () => targetKey(),
  installSuggestedApp: (...a: unknown[]) => install(...a),
  grantSuggestedApp: (...a: unknown[]) => grant(...a),
  installProgress: () => progress(),
  cancelInstall: () => Promise.resolve(),
}));
vi.mock("../components/AppSidebar", () => ({ useSidebarLayout: () => false }));

const { default: PluginOfferPage } = await import("./PluginOfferPage");
const { ToastContext } = await import("../hooks/useToast");
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };

const show = () =>
  render(
    <ToastContext.Provider value={toast}>
      <MemoryRouter initialEntries={["/apps/offer/com.example.offer"]}>
        <Routes>
          <Route path="/apps/offer/:id" element={<PluginOfferPage />} />
        </Routes>
      </MemoryRouter>
    </ToastContext.Provider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  suggested.mockReturnValue([app]);
  installer.mockReturnValue(live);
  targetKey.mockReturnValue("darwin-aarch64");
  detect.mockResolvedValue(null);
  plugins.mockReturnValue([]);
  progress.mockResolvedValue({ downloaded: 50, total: 100, running: true, stage: "downloading" });
  attached.mockReturnValue(false);
  channel.mockReturnValue(null);
  liveChannel.mockResolvedValue("stable");
  start.mockResolvedValue({ pageUrl: "http://127.0.0.1:1/", pageToken: "t", origin: "http://127.0.0.1:1" });
});
afterEach(cleanup);

describe("PluginOfferPage", () => {
  it("says what it downloads and from where, and downloads nothing until Install", () => {
    show();
    expect(screen.getByText(/dl\.example\.com/)).toBeTruthy();
    expect(install).not.toHaveBeenCalled();
  });

  it("installs on Install and tells the user", async () => {
    install.mockResolvedValue(undefined);
    show();
    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    await waitFor(() => expect(install).toHaveBeenCalledWith(app));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(screen.getByText("Finish in the installer, then come back here to open Example.")).toBeTruthy();
  });

  it.each([
    ["verification", "The download didn't match what the publisher signed. Nothing was installed."],
    ["offline", "Couldn't reach the download. Check your connection and try again."],
    ["space", "There isn't enough free space for the download. Free some space and try again."],
    ["blocked", "Your system wouldn't open the installer. Get Example from the publisher's website instead."],
    ["not-set-up", "This app's publisher details are not set up yet."],
    ["something odd", "Couldn't install Example"],
  ])("words the %s failure plainly and offers the website", async (code, text) => {
    install.mockRejectedValue(code);
    show();
    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    expect(await screen.findByText(text)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Download from the publisher's website instead" }));
    expect(open).toHaveBeenCalledWith("https://example.com");
  });

  it("a cancel needs no message", async () => {
    install.mockRejectedValue("cancelled");
    show();
    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    await waitFor(() => expect(install).toHaveBeenCalled());
    expect(screen.queryByText(/Couldn't/)).toBeNull();
  });

  it("shows the three steps with the current one marked", async () => {
    install.mockReturnValue(new Promise(() => undefined));
    progress.mockResolvedValue({ downloaded: 100, total: 100, running: true, stage: "verifying" });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    const current = await screen.findByText("Check the publisher's signatures", { selector: "li" });
    await waitFor(() => expect(current.getAttribute("aria-current")).toBe("step"));
    expect(screen.getByText("Download Example")).toBeTruthy();
    expect(screen.getByText("Open the installer")).toBeTruthy();
  });

  it("offers Open instead of Install when a signed copy is already installed", async () => {
    detect.mockResolvedValue("/Applications/Example.app/Contents/MacOS/example");
    openStandalone.mockResolvedValue(undefined);
    show();
    expect(await screen.findByText("Example is already installed on this computer.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Install" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open Example" }));
    await waitFor(() => expect(openStandalone).toHaveBeenCalledWith(app.id));
  });

  it("once the app is installed, Open goes to its page", () => {
    suggested.mockReturnValue([]);
    plugins.mockReturnValue([{ id: app.id }]);
    show();
    expect(screen.getByText("Example is installed.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open Example" })).toBeTruthy();
    expect(install).not.toHaveBeenCalled();
  });

  it("tells an Intel Mac the app runs on the CPU only, and nobody else", () => {
    const note = "On this Mac the app runs on the CPU only, so it is slower than on a Mac with Apple silicon.";
    show();
    expect(screen.queryByText(note)).toBeNull();
    cleanup();
    targetKey.mockReturnValue("darwin-x86_64");
    show();
    expect(screen.getByText(note)).toBeTruthy();
  });

  it("says so when there is no installer for this computer, or no such suggestion", () => {
    installer.mockReturnValue(undefined);
    show();
    expect(screen.getByText("Example isn't available for this computer yet.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download from the publisher's website instead" })).toBeTruthy();
    cleanup();
    suggested.mockReturnValue([]);
    show();
    expect(screen.getByText("This suggestion isn't available")).toBeTruthy();
  });

  it("a live Preen offer starts the trial, names the counting host and says the count is anonymous", async () => {
    installer.mockReturnValue({ host: "updates.preenwildlife.com", pending: false });
    suggested.mockReturnValue([{ ...app, offer: "cull" }]);
    install.mockResolvedValue(undefined);
    show();
    expect(screen.getByText(/through updates\.preenwildlife\.com.*nothing that identifies you/)).toBeTruthy();
    expect(screen.getByText("Free 30-day trial for Lifer users")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start free trial" }));
    await waitFor(() => expect(install).toHaveBeenCalledWith(expect.objectContaining({ offer: "cull" })));
  });

  it("lists what the app may do next to the button, and the click allows exactly that", async () => {
    const scoped = { ...app, scopes: ["userdata.read", "imports.write"] };
    suggested.mockReturnValue([scoped]);
    grant.mockResolvedValue({});
    install.mockResolvedValue(undefined);
    show();
    expect(screen.getByText(/also lets Example connect to Lifer/)).toBeTruthy();
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "See your life list, targets, seen species and your own photos",
      "Import photos into your library",
    ]);
    expect(grant).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    await waitFor(() => expect(install).toHaveBeenCalled());
    expect(grant).toHaveBeenCalledWith(scoped);
    expect(grant.mock.invocationCallOrder[0]).toBeLessThan(install.mock.invocationCallOrder[0]);
  });

  it("still installs when the grant fails; the app then asks in the usual dialog", async () => {
    suggested.mockReturnValue([{ ...app, scopes: ["userdata.read"] }]);
    grant.mockRejectedValue(new Error("no"));
    install.mockResolvedValue(undefined);
    show();
    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    await waitFor(() => expect(install).toHaveBeenCalled());
  });

  it("warns before a Windows install that has no Windows signature", () => {
    installer.mockReturnValue({ ...live, unsigned: true });
    show();
    expect(
      screen.getByText("Windows may warn that it doesn't recognise Example. Choose More info, then Run anyway."),
    ).toBeTruthy();
  });

  it("labels a copy installed from beta until stable is published", async () => {
    channel.mockReturnValue("beta");
    liveChannel.mockResolvedValue("beta");
    show();
    expect(await screen.findByText("Beta")).toBeTruthy();
    cleanup();
    liveChannel.mockResolvedValue("stable");
    show();
    await waitFor(() => expect(screen.queryByText("Beta")).toBeNull());
  });

  describe("a licence key", () => {
    const KEY = "EXAMPLE-K1-ABCD-EFGH";
    const licensable = {
      ...app,
      offer: "cull" as const,
      capabilities: ["licence"],
      licenceKeyPrefix: "EXAMPLE-K1-",
      betaUrl: "https://example.com/beta",
      buyUrl: "https://example.com/buy",
    };
    const enter = (text: string) => {
      fireEvent.click(screen.getByRole("button", { name: "I have a licence key" }));
      fireEvent.change(screen.getByLabelText("Licence key"), { target: { value: text } });
      fireEvent.click(screen.getByRole("button", { name: "Activate" }));
    };
    beforeEach(() => {
      suggested.mockReturnValue([licensable]);
    });

    it("opens the beta and buy pages", () => {
      show();
      fireEvent.click(screen.getByRole("button", { name: "Join the beta" }));
      fireEvent.click(screen.getByRole("button", { name: "Get Example" }));
      expect(open.mock.calls).toEqual([["https://example.com/beta"], ["https://example.com/buy"]]);
    });

    it("a pasted key loses its spaces and line breaks and reaches the running app", async () => {
      plugins.mockReturnValue([{ id: app.id }]);
      request.mockResolvedValue({ ok: true, name: "Ada Lovelace" });
      show();
      enter("  EXAMPLE-K1-ABCD-\n EFGH \n");
      expect(await screen.findByText("Activated for Ada Lovelace")).toBeTruthy();
      expect(start).toHaveBeenCalledWith(app.id);
      expect(request).toHaveBeenCalledWith(app.id, "licence.activate", { key: KEY });
      // The success message names the licensee; the licence line would repeat it.
      expect(screen.queryByText("Licensed to Ada Lovelace")).toBeNull();
      expect(install).not.toHaveBeenCalled();
    });

    it("something that isn't a key gets a hint and goes nowhere", () => {
      plugins.mockReturnValue([{ id: app.id }]);
      show();
      enter("hello");
      expect(screen.getByText("Licence keys start with EXAMPLE-K1-")).toBeTruthy();
      expect(request).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
    });

    it("installs the app first when it's missing, then hands the key over once it's there", async () => {
      install.mockImplementation(async () => {
        plugins.mockReturnValue([{ id: app.id }]);
        return "beta";
      });
      request.mockResolvedValue({ ok: true, name: "Ada" });
      show();
      enter(KEY);
      await waitFor(() => expect(install).toHaveBeenCalled());
      expect(await screen.findByText("Activated for Ada")).toBeTruthy();
      expect(request).toHaveBeenCalledWith(app.id, "licence.activate", { key: KEY });
    });

    it("on Windows the key is copied and the app opens in its own window to paste it", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.assign(navigator, { clipboard: { writeText } });
      const before = window.liferSetup;
      window.liferSetup = { ...window.liferSetup, platform: "win32" } as typeof window.liferSetup;
      detect.mockResolvedValue("C:/Users/me/AppData/Local/Example/example.exe");
      try {
        show();
        await waitFor(() => expect(screen.getByRole("button", { name: "I have a licence key" })).toBeTruthy());
        enter(KEY);
        expect(
          await screen.findByText(
            "Your key is copied. In Example, open Settings, then Licence, choose Activate and paste it.",
          ),
        ).toBeTruthy();
        expect(writeText).toHaveBeenCalledWith(KEY);
        expect(openStandalone).toHaveBeenCalledWith(app.id);
        expect(request).not.toHaveBeenCalled();
      } finally {
        window.liferSetup = before;
      }
    });

    it("a failed install drops the key", async () => {
      install.mockRejectedValue("offline");
      show();
      enter(KEY);
      expect(await screen.findByText("Couldn't reach the download. Check your connection and try again.")).toBeTruthy();
      expect(request).not.toHaveBeenCalled();
    });

    it("shows the app's own words when it refuses, and can try again", async () => {
      plugins.mockReturnValue([{ id: app.id }]);
      request.mockResolvedValueOnce({ ok: false, reason: "limit-reached", message: "This key is on 2 computers." });
      request.mockResolvedValueOnce({ ok: true, name: "Ada" });
      show();
      enter(KEY);
      expect(await screen.findByText("This key is on 2 computers.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Activate" }));
      expect(await screen.findByText("Activated for Ada")).toBeTruthy();
      expect(request).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["timeout", "This version of Example can't take a key from Lifer yet. Open Example and choose Activate licence."],
      ["closed", "Example closed before it took your key. Try again."],
    ] as const)("words a %s plainly", async (code, text) => {
      const { HostRequestError } = await import("../lib/pluginHost");
      plugins.mockReturnValue([{ id: app.id }]);
      request.mockRejectedValue(new HostRequestError(code));
      show();
      enter(KEY);
      expect(await screen.findByText(text)).toBeTruthy();
    });

    it.each([
      [{ licensed: true, name: "Ada" }, "Licensed to Ada"],
      [{ licensed: true, kind: "beta" }, "Beta"],
      [
        { licensed: false, kind: "trial", trialEndsAt: new Date(Date.now() + 11.5 * 86_400_000).toISOString() },
        "Trial, 12 days left",
      ],
      [{ licensed: false, kind: "trial", trialEndsAt: "2020-01-01T00:00:00Z" }, "Trial ended"],
    ])("asks a running app for its licence: %j", async (status, text) => {
      attached.mockReturnValue(true);
      request.mockResolvedValue(status);
      show();
      expect(await screen.findByText(text)).toBeTruthy();
      expect(request).toHaveBeenCalledWith(app.id, "licence.status", {});
    });

    it("never starts the app just to ask", () => {
      show();
      expect(request).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
    });
  });

  describe("a placeholder offer", () => {
    beforeEach(() => {
      installer.mockReturnValue({ host: "updates.preenwildlife.com", pending: true });
      suggested.mockReturnValue([{ ...app, offer: "cull", homepage: "https://preenwildlife.com" }]);
    });

    it.each([
      ["en-GB", "Then a £99 one-time licence, VAT included, no subscription"],
      ["de-DE", "Then a €99 one-time licence, VAT included, no subscription"],
    ])("shows one price for %s", (lang, text) => {
      vi.spyOn(navigator, "language", "get").mockReturnValue(lang);
      show();
      expect(screen.getByText(text)).toBeTruthy();
      vi.restoreAllMocks();
    });

    it("shows the trial disabled as Available soon, still opens Learn more, and requests nothing before a press", () => {
      show();
      expect(open).not.toHaveBeenCalled();
      expect(install).not.toHaveBeenCalled();
      const soon = screen.getByRole("button", { name: "Available soon" }) as HTMLButtonElement;
      expect(soon.disabled).toBe(true);
      expect(screen.getByText("Then a $99 one-time licence, no subscription")).toBeTruthy();
      expect(screen.queryByText(/counts each download/)).toBeNull();
      fireEvent.click(soon);
      expect(install).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Learn more" }));
      expect(open).toHaveBeenCalledWith("https://preenwildlife.com");
    });

    it("Hide turns suggestions off and leaves the page", () => {
      show();
      fireEvent.click(screen.getByRole("button", { name: "Hide" }));
      expect(setShow).toHaveBeenCalledWith(false);
    });
  });
});
