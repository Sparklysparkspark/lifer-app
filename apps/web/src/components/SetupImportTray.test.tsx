// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const post = vi.fn();
const get = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
}));

const { default: SetupImportTray } = await import("./SetupImportTray");
const { startSetupImport } = await import("../lib/setupImport");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

describe("SetupImportTray", () => {
  it("follows setup's kept folders from the start until they're all in", async () => {
    let status = { queued: 2, waitingForSpecies: true, scanning: false };
    get.mockImplementation(() => Promise.resolve(status));
    post.mockResolvedValue({ ok: true });
    render(<SetupImportTray />);
    expect(get).not.toHaveBeenCalled();

    await act(() => startSetupImport(["/Volumes/External SSD/Photos", "/Users/me/Pictures/Wildlife"]));
    expect(post).toHaveBeenCalledWith("/library/import-in-place", {
      folders: ["/Volumes/External SSD/Photos", "/Users/me/Pictures/Wildlife"],
    });
    expect(await screen.findByText("Your photos import where they are once the species lists finish.")).toBeTruthy();

    // Every folder in: the tray goes, and stops following.
    status = { queued: 0, waitingForSpecies: false, scanning: false };
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull(), { timeout: 5000 });
    expect(localStorage.getItem("lifer:setupImport")).toBeNull();
  }, 10_000);
});
