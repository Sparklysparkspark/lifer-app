// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const start = vi.fn(() => Promise.resolve(true));
const uncovered = {
  recommended: [{ id: "canada-mammalia", region: "Canada", taxon: "mammalia", sizeBytes: 140_000, covers: 4 }],
  uncovered: [],
  scientificNames: ["Alces alces", "Castor canadensis", "Ursus americanus", "Vulpes vulpes"],
};

vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: {
    get: (url: string) => (url === "/offline-packs/uncovered" ? Promise.resolve(uncovered) : new Promise(() => {})),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  useSettings: () => ({ settings: { speciesNamingStyles: [] }, error: null }),
}));

let jobStatus: { running: boolean } | null = null;
vi.mock("../../hooks/usePackDownloadStatus", () => ({
  usePackDownloadJob: () => ({ status: jobStatus, starting: false, cancelling: false, actionError: null, start }),
}));

const { PhotographedPackPrompt } = await import("./PackPrompts");

describe("PhotographedPackPrompt", () => {
  beforeEach(() => {
    localStorage.clear();
    jobStatus = null;
  });

  it("offers nothing while another download, such as setup's, is still bringing lists in", async () => {
    jobStatus = { running: true };
    render(
      <MemoryRouter>
        <PhotographedPackPrompt onDownloaded={() => {}} />
      </MemoryRouter>,
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText(/species in your photos aren't on any species list/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Download Canada/ })).toBeNull();
  });

  it("offers the pack covering photographed species, until Not now", async () => {
    const { unmount } = render(
      <MemoryRouter>
        <PhotographedPackPrompt onDownloaded={() => {}} />
      </MemoryRouter>,
    );
    expect(
      await screen.findByText("4 species in your photos aren't on any species list you've downloaded"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Download Canada/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: "See other downloads" }).getAttribute("href")).toContain("Alces%20alces");

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("button", { name: /^Download Canada/ })).toBeNull();
    unmount();

    // Stays dismissed next time.
    render(
      <MemoryRouter>
        <PhotographedPackPrompt onDownloaded={() => {}} />
      </MemoryRouter>,
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole("button", { name: /^Download Canada/ })).toBeNull();
  });

  it("downloads every suggested pack at once when there are several", async () => {
    uncovered.recommended = [
      { id: "canada-mammalia", region: "Canada", taxon: "mammalia", sizeBytes: 140_000, covers: 3 },
      { id: "belize-mammalia", region: "Belize", taxon: "mammalia", sizeBytes: 60_000, covers: 1 },
    ];
    render(
      <MemoryRouter>
        <PhotographedPackPrompt onDownloaded={() => {}} />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/All 2 downloads have 4 of them/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Download all 2" }));
    expect(start).toHaveBeenCalledWith("/offline-packs/download", { packIds: ["canada-mammalia", "belize-mammalia"] });
  });
});
