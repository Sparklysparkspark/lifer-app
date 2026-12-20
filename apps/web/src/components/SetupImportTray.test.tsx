// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const post = vi.fn();
const get = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
}));

const { default: SetupImportTray } = await import("./SetupImportTray");
const { ToastProvider } = await import("./ToastProvider");
const { startSetupImport } = await import("../lib/setupImport");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

describe("SetupImportTray", () => {
  it("follows setup's kept folders from the start until they're all in", async () => {
    let status = { queued: 2, waitingForSpecies: true, scanning: false };
    get.mockImplementation((path: string) =>
      Promise.resolve(path === "/library/set-aside" ? { total: 2, files: [] } : status),
    );
    post.mockResolvedValue({ ok: true });
    render(
      <MemoryRouter>
        <ToastProvider>
          <SetupImportTray />
        </ToastProvider>
      </MemoryRouter>,
    );
    expect(get).not.toHaveBeenCalled();

    await act(() => startSetupImport(["/Volumes/External SSD/Photos", "/Users/me/Pictures/Wildlife"]));
    expect(post).toHaveBeenCalledWith("/library/import-in-place", {
      folders: ["/Volumes/External SSD/Photos", "/Users/me/Pictures/Wildlife"],
    });
    expect(await screen.findByText("Your photos import where they are once the species lists finish.")).toBeTruthy();

    // Every folder in: the tray goes and stops following, and the photos it couldn't name are
    // pointed out, since they aren't in the Gallery.
    status = { queued: 0, waitingForSpecies: false, scanning: false };
    expect(
      await screen.findByText(/^2 photos need a species before they join your library\./, {}, { timeout: 5000 }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Match species" })).toBeTruthy();
    expect(screen.queryByText("Your photos import where they are once the species lists finish.")).toBeNull();
    expect(localStorage.getItem("lifer:setupImport")).toBeNull();
  }, 10_000);
});
