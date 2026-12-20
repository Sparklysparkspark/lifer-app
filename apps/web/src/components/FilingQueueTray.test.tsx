// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { idleJobStatus } from "@lifer/shared";

const post = vi.fn();
const get = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
}));
const toast = { show: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() };
vi.mock("../hooks/useToast", () => ({ useToast: () => toast }));

const { default: FilingQueueTray } = await import("./FilingQueueTray");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const waiting = (over: object) => ({
  volumeId: "ssd",
  folder: null,
  label: "External SSD",
  connected: false,
  kinds: ["raw"],
  moves: 12,
  copies: 0,
  failed: 0,
  lastError: null,
  newest: "2026-12-01T10:00:00Z",
  recent: true,
  ...over,
});

function serve(queue: object) {
  get.mockImplementation((path: string) =>
    Promise.resolve(
      path === "/storage-volumes"
        ? {
            volumes: [
              { id: "ssd", label: "External SSD", connected: false },
              { id: "backup", label: "Backup", connected: true },
            ],
          }
        : { ...idleJobStatus(), label: null, moved: 0, failed: 0, waiting: [], ...queue },
    ),
  );
}

describe("FilingQueueTray", () => {
  it("asks for the drive during an import and offers another one instead", async () => {
    serve({ waiting: [waiting({})] });
    post.mockResolvedValue({ ok: true });
    render(<FilingQueueTray />);
    expect(await screen.findByText("Connect External SSD for this import's RAWs")).toBeTruthy();
    expect(screen.getByText(/^12 RAWs wait for External SSD\./)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Use another drive this time" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Backup" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/filing/queue/redirect", { from: "ssd", to: "backup" }));
  });

  it("only counts what waits once the import is long over, copies too", async () => {
    serve({ waiting: [waiting({ recent: false, kinds: ["raw", "video"], copies: 3 })] });
    render(<FilingQueueTray />);
    expect(await screen.findByText("12 files wait for External SSD. 3 copies wait for External SSD.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use another drive this time" })).toBeNull();
  });

  it("says files are being saved to the library, and why when that keeps failing", async () => {
    serve({ saving: 4, savingWaits: false, savingError: null });
    render(<FilingQueueTray />);
    expect(await screen.findByText("Saving 4 to your library…")).toBeTruthy();
    cleanup();
    serve({ saving: 4, savingWaits: false, savingError: "Lifer isn't allowed to write there." });
    render(<FilingQueueTray />);
    expect(
      await screen.findByText(
        "Couldn't save 4 to your library: Lifer isn't allowed to write there. Lifer keeps trying.",
      ),
    ).toBeTruthy();
    cleanup();
    serve({ saving: 4, savingWaits: true, savingError: null });
    render(<FilingQueueTray />);
    expect(await screen.findByText("Waiting for your library drive to save 4.")).toBeTruthy();
  });

  it("shows nothing when no file waits", async () => {
    serve({});
    const { container } = render(<FilingQueueTray />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});
