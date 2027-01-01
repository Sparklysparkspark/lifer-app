// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
const poll = vi.hoisted(() => ({ status: null as unknown, start: null as unknown as ReturnType<typeof vi.fn> }));
vi.mock("../../hooks/useJobPoll", () => ({
  useJobPoll: () => ({ status: poll.status, start: poll.start, cancel: vi.fn(), starting: false }),
}));
vi.mock("../../lib/pickFolderNative", () => ({
  pickFolderNative: vi.fn().mockResolvedValue("/Photos/Before Lifer/Barn Owl"),
}));

const { default: SpeciesFolderImport } = await import("./SpeciesFolderImport");

const OWL = { id: "owl-id", scientific_name: "Tyto alba", common_name: "Barn Owl" };
const idle = { running: false, finishedAt: null, phase: null, error: null };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  poll.status = idle;
  poll.start = vi.fn().mockResolvedValue(true);
  get.mockImplementation((path: string) =>
    path.startsWith("/library/inspect-folder")
      ? Promise.resolve({ liferLibrary: false, species: OWL })
      : Promise.resolve({ results: [] }),
  );
});

describe("SpeciesFolderImport", () => {
  it("guesses the species from the folder's name and imports the folder as it, in place by default", async () => {
    render(
      <MemoryRouter>
        <SpeciesFolderImport />
      </MemoryRouter>,
    );
    const start = screen.getByRole("button", { name: "Import folder" });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
    await screen.findByText("From the folder's name");
    // The folder and the species it names.
    expect(screen.getAllByText("Barn Owl")).toHaveLength(2);
    fireEvent.click(start);
    await waitFor(() =>
      expect(poll.start).toHaveBeenCalledWith("/library/reimport", {
        paths: ["/Photos/Before Lifer/Barn Owl"],
        speciesId: "owl-id",
        copy: false,
      }),
    );
  });

  it("remembers Copy into my library", async () => {
    const { unmount } = render(
      <MemoryRouter>
        <SpeciesFolderImport />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy into my library" }));
    unmount();
    render(
      <MemoryRouter>
        <SpeciesFolderImport />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
    await screen.findByText("From the folder's name");
    fireEvent.click(screen.getByRole("button", { name: "Import folder" }));
    await waitFor(() =>
      expect(poll.start).toHaveBeenCalledWith("/library/reimport", expect.objectContaining({ copy: true })),
    );
  });

  it("links to the species once its import is done", async () => {
    const page = () => (
      <MemoryRouter>
        <SpeciesFolderImport />
      </MemoryRouter>
    );
    const { rerender } = render(page());
    fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
    await screen.findByText("From the folder's name");
    fireEvent.click(screen.getByRole("button", { name: "Import folder" }));
    await waitFor(() => expect(poll.start).toHaveBeenCalled());
    poll.status = {
      ...idle,
      finishedAt: "2027-01-01T00:00:00Z",
      jpegsRecovered: 12,
      jpegsAlreadyKnown: 0,
      rawsRecovered: 0,
      jpegsRejected: 0,
    };
    // The next poll's render.
    rerender(page());
    const link = await screen.findByRole("link", { name: "Open Barn Owl" });
    expect(link.getAttribute("href")).toBe("/species/owl-id");
    expect(screen.getByText("Added 12 photos.")).toBeTruthy();
    const check = screen.getByRole("link", { name: "Check for strays" });
    expect(check.getAttribute("href")).toBe("/species/owl-id?checkStrays=1");
    // One photo is no set to compare.
    poll.status = { ...(poll.status as object), jpegsRecovered: 1 };
    rerender(page());
    expect(screen.queryByRole("link", { name: "Check for strays" })).toBeNull();
  });
});
