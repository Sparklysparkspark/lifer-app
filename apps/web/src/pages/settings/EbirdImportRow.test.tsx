// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../i18n";

const get = vi.fn();
const post = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
}));
const toast = { show: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() };
vi.mock("../../hooks/useToast", () => ({ useToast: () => toast }));

const { default: EbirdImportRow } = await import("./EbirdImportRow");
const { default: EbirdImportTray } = await import("../../components/EbirdImportTray");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const idle = {
  running: false,
  phase: null,
  downloadedBytes: null,
  totalBytes: null,
  processed: null,
  total: null,
  currentItem: null,
  error: null,
  finishedAt: 1,
  cancelRequested: false,
  cancelled: false,
  result: null,
};
const names = Array.from({ length: 300 }, (_, i) => `Nonexistus nullus ${i}`);
const result = {
  totalRows: 9000,
  uniqueSpecies: 1250,
  matched: 950,
  alreadySeenOrCollected: 900,
  unmatched: names.length,
  unmatchedNames: names,
  addedSpeciesIds: ["s1"],
  checklists: null,
  undone: null,
};

describe("EbirdImportRow", () => {
  it("shows the last import's result on return, with formatted counts, the names in a list, and Undo", async () => {
    get.mockResolvedValue({ ...idle, result });
    post.mockResolvedValue({ removed: 1 });
    render(
      <MemoryRouter>
        <EbirdImportRow />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/1,250 species in the file/)).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(300);
    expect(screen.getByText(/Checklists couldn't be read/)).toBeTruthy();

    get.mockResolvedValue({ ...idle, result: { ...result, undone: 1 } });
    fireEvent.click(screen.getByRole("button", { name: "Undo this import" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/imports/ebird-csv/undo", { speciesIds: ["s1"] }));
    expect(await screen.findByText(/Import undone/)).toBeTruthy();
    expect(screen.queryByRole("listitem")).toBeNull();
  });
});

describe("EbirdImportTray", () => {
  const finishWhile = async (withRow: boolean) => {
    get.mockResolvedValueOnce({ ...idle, running: true, phase: "species" });
    get.mockResolvedValue({ ...idle, result });
    render(
      <MemoryRouter>
        <EbirdImportTray />
        {withRow && <EbirdImportRow />}
      </MemoryRouter>,
    );
    // The tray's second poll sees the run finished.
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(withRow ? 2 : 1), { timeout: 3000 });
  };

  it("announces the end with Show when the settings row isn't on screen", async () => {
    await finishWhile(false);
    await waitFor(() => expect(toast.show).toHaveBeenCalledTimes(1));
    const [message, options] = toast.show.mock.calls[0];
    expect(message).toBe("eBird import finished. 1 species newly seen.");
    expect(options.actions[0].label).toBe("Show");
  });

  it("stays quiet when the row shows the result in place", async () => {
    await finishWhile(true);
    expect(toast.show).not.toHaveBeenCalled();
  });
});
