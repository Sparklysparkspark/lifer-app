// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../hooks/useDeploymentMode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useDeploymentMode")>()),
  useServerInfo: () => ({ dataDir: "/Users/me/Pictures/Lifer" }),
  useDeploymentMode: () => "desktop",
}));
const get = vi.fn();
const post = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
}));

const { default: BringOverGroup } = await import("./BringOverGroup");
const { ConfirmContext } = await import("../../hooks/useConfirm");
const { ToastContext } = await import("../../hooks/useToast");
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
const confirm = vi.fn();

const LONG = `/Volumes/Photos/${"Wildlife archive ".repeat(11)}/Lifer`;
const found = {
  libraryFolder: LONG,
  bytes: 3 * 1024 ** 3,
  clone: false,
  freeBytes: 1e12,
  remote: false,
  blocked: null,
};
const idle = { phase: "idle", fraction: 0, bytesDone: 0, bytesTotal: 0, error: null, summary: null };
const jobIdle = {
  running: false,
  phase: null,
  downloadedBytes: null,
  totalBytes: null,
  processed: null,
  total: null,
  currentItem: null,
  error: null,
  cancelRequested: false,
  cancelled: false,
  finishedAt: null,
  result: null,
};
const summary = {
  added: 12400,
  alreadyThere: 35,
  keptBoth: [] as { kind: string; name: string }[],
  reconnect: [] as string[],
  dropped: 0,
  secretsDropped: 0,
  finishedAt: "2026-12-25T10:00:00Z",
  undoneAt: null as string | null,
};
let replies: Record<string, unknown>;
let routes: Record<string, unknown>;
const invoke = vi.fn(async (cmd: string) => replies[cmd]);

function show() {
  render(
    <MemoryRouter>
      <ToastContext.Provider value={toast}>
        <ConfirmContext.Provider value={confirm}>
          <BringOverGroup />
        </ConfirmContext.Provider>
      </ToastContext.Provider>
    </MemoryRouter>,
  );
}

const done = { ...idle, phase: "done", summary: { broughtOverAt: 1766620800, added: 12400 } };

beforeEach(() => {
  Object.assign(window, { __TAURI__: { core: { invoke } }, __LIFER_APP__: "beaver" });
  replies = { bring_over_find: found, bring_over_status: idle, library_backups: [] };
  routes = {
    "/settings/library-state": { photos: 0, albums: 0, trips: 0, otherModes: 0 },
    "/library/merge": { ...jobIdle, summary: null },
  };
  get.mockImplementation(async (path: string) => {
    const route = path.split("?")[0];
    if (route === "/library/merge/decisions") return routes[path] ?? { items: [] };
    return routes[route];
  });
  post.mockResolvedValue({ ok: true });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  delete (window as { __TAURI__?: unknown }).__TAURI__;
  delete (window as { __LIFER_APP__?: unknown }).__LIFER_APP__;
});

describe("BringOverGroup", () => {
  it("offers a found library with its whole folder, and starts the job once", async () => {
    show();
    const button = await screen.findByRole("button", { name: "Bring it over" });
    expect(screen.getByText("Wildlife archive", { exact: false })).toBeTruthy();
    expect(screen.getByText(/Your photos stay where they are/)).toBeTruthy();
    expect(screen.queryByText(/kept once/)).toBeNull();
    fireEvent.click(button);
    await waitFor(() => expect(invoke.mock.calls.filter(([c]) => c === "bring_over_start")).toHaveLength(1));
  });

  it("explains the merge before starting when this library has photos", async () => {
    routes["/settings/library-state"] = { photos: 40, albums: 0, trips: 0, otherModes: 0 };
    show();
    expect(await screen.findByText(/any photo in both libraries is kept once/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Bring it over" })).toBeTruthy();
  });

  it("says why it is blocked, with Open Lifer and Check again", async () => {
    replies.bring_over_find = { ...found, blocked: "updating" };
    show();
    expect(await screen.findByText(/Open Lifer once to finish its update/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Bring it over" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open Lifer" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("bring_over_open_other", undefined));
  });

  it("has no Open Lifer when Lifer can't clear the block", async () => {
    replies.bring_over_find = { ...found, blocked: "newer" };
    show();
    expect(await screen.findByRole("button", { name: "Check again" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open Lifer" })).toBeNull();
  });

  it("shows progress with Cancel while copying, and the slow-disk line for a big plain copy", async () => {
    replies.bring_over_status = { ...idle, phase: "copying", bytesDone: 5e9, bytesTotal: 2e12, fraction: 0.0025 };
    show();
    expect(await screen.findByRole("progressbar")).toBeTruthy();
    expect(screen.getByText(/can't make instant copies/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("bring_over_cancel", undefined));
  });

  it("has no Cancel once switching", async () => {
    replies.bring_over_status = { ...idle, phase: "switching", fraction: 0.5 };
    show();
    expect(await screen.findByText(/Opening your library/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("follows the merge with its counts so far, without blocking or a Cancel", async () => {
    replies.bring_over_status = { ...idle, phase: "merging" };
    routes["/library/merge"] = {
      ...jobIdle,
      running: true,
      phase: "merging",
      processed: 40,
      total: 80,
      summary: { ...summary, added: 1200, alreadyThere: 3, finishedAt: null },
    };
    show();
    expect(await screen.findByText(/So far 1,200 photos merged in, 3 already here/)).toBeTruthy();
    expect(screen.getByText(/keep using \w+ while this runs/)).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("50");
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("offers Retry when the merge stopped", async () => {
    replies.bring_over_status = { ...idle, phase: "merging", error: "The photos set aside for the merge are missing." };
    show();
    expect(await screen.findByText("The merge stopped")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("bring_over_start", undefined));
  });

  it("when done, shows the date and Move back", async () => {
    replies = { bring_over_find: null, bring_over_status: done, library_backups: [] };
    show();
    expect(await screen.findByText(/Brought over on/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo merge" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Move back to Lifer" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("handover_move_back", undefined));
    expect(screen.queryByText("Your library folder is inside Lifer's app folder")).toBeNull();
  });

  it("offers to move a library the shell finds inside Lifer's app folder", async () => {
    const summary = { ...done.summary, libraryInOtherAppData: true };
    replies = { bring_over_find: null, bring_over_status: { ...done, summary }, library_backups: [] };
    show();
    expect(await screen.findByText("Your library folder is inside Lifer's app folder")).toBeTruthy();
  });

  it("sums up a merge: counts, 300 same-name albums with a filter, and apps to connect again", async () => {
    replies = { bring_over_find: null, bring_over_status: done, library_backups: [] };
    const keptBoth = Array.from({ length: 300 }, (_, i) => ({
      kind: i % 2 ? "trip" : "album",
      name: i === 7 ? `Kenya ${"and Tanzania ".repeat(20)}` : `Album ${i}`,
    }));
    routes["/library/merge"] = {
      ...jobIdle,
      summary: { ...summary, keptBoth, reconnect: ["Lightroom Classic", "iNaturalist"] },
    };
    show();
    expect(await screen.findByText("12,400 photos merged in, 35 were already here and are kept once")).toBeTruthy();
    const list = screen.getByRole("list", { name: /300 albums and trips/ });
    expect(within(list).getAllByRole("listitem")).toHaveLength(300);
    fireEvent.change(screen.getByLabelText("Filter by name"), { target: { value: "kenya" } });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("Connect these 2 apps again")).toBeTruthy();
    expect(screen.getByText("Lightroom Classic")).toBeTruthy();
  });

  it("reviews the merge a page at a time, each photo opening full size", async () => {
    replies = { bring_over_find: null, bring_over_status: done, library_backups: [] };
    routes["/library/merge"] = { ...jobIdle, summary };
    const page = (from: number, n: number) => ({
      items: Array.from({ length: n }, (_, i) => ({
        id: from + i,
        table: "captures_all",
        action: "added",
        rowKey: null,
        sourceKey: null,
        detail: null,
        photo: { id: `p${from + i}`, file: `/Volumes/Archive/IMG_${from + i}.JPG`, takenAt: null },
      })),
    });
    routes["/library/merge/decisions?action=added&table=captures_all&after=0&limit=500"] = page(1, 500);
    routes["/library/merge/decisions?action=added&table=captures_all&after=500&limit=500"] = page(501, 2);
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    expect(await screen.findByText("IMG_1.JPG")).toBeTruthy();
    // The tab already showing keeps its list.
    fireEvent.click(screen.getByRole("button", { name: /Merged in/ }));
    expect(screen.getByText("IMG_1.JPG")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show 200 more" }));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith("/library/merge/decisions?action=added&table=captures_all&after=500&limit=500"),
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Open photo" })[0]);
    expect(await screen.findByRole("dialog", { name: /IMG_1|photo/i })).toBeTruthy();
  });

  it("undoes a merge only after a confirm that says what happens", async () => {
    replies = { bring_over_find: null, bring_over_status: done, library_backups: [] };
    routes["/library/merge"] = { ...jobIdle, summary };
    confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    show();
    const undo = await screen.findByRole("button", { name: "Undo merge" });
    fireEvent.click(undo);
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0][0].message).toMatch(/12,400 photos merged in leave this library/);
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(undo);
    await waitFor(() => expect(post).toHaveBeenCalledWith("/library/merge/undo"));
  });

  it("says an undone merge was undone, with no Undo or Review", async () => {
    replies = { bring_over_find: null, bring_over_status: done, library_backups: [] };
    routes["/library/merge"] = { ...jobIdle, summary: { ...summary, undoneAt: "2026-12-26T10:00:00Z" } };
    show();
    expect(await screen.findByText(/Merge undone on/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo merge" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
  });

  it("names backups in plain words, and removes one only after the confirm", async () => {
    replies = {
      bring_over_find: null,
      bring_over_status: idle,
      library_backups: [
        {
          id: "2026-12-25 Beaver before bring-over",
          label: "2026-12-25 Beaver before bring-over",
          bytes: 1024,
          createdAt: 0,
        },
        { id: "other", label: "Your Lifer library before it came over", bytes: 2048, createdAt: 0 },
      ],
    };
    confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    show();
    expect(await screen.findByText(/^Beaver before the bring-over, /)).toBeTruthy();
    expect(screen.getByText("Your Lifer library before it came over")).toBeTruthy();
    const remove = screen.getAllByRole("button", { name: "Remove" })[0];
    fireEvent.click(remove);
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(invoke).not.toHaveBeenCalledWith("library_backup_remove", expect.anything());
    fireEvent.click(remove);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("library_backup_remove", { id: "2026-12-25 Beaver before bring-over" }),
    );
  });

  it("renders nothing in a Lifer with no backups, or a browser", async () => {
    delete (window as { __LIFER_APP__?: unknown }).__LIFER_APP__;
    const { container } = render(<BringOverGroup />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("library_backups", undefined));
    delete (window as { __TAURI__?: unknown }).__TAURI__;
    Object.assign(window, { __LIFER_APP__: "beaver" });
    const browser = render(<BringOverGroup />);
    await new Promise((r) => setTimeout(r, 0));
    expect(container.innerHTML).toBe("");
    expect(browser.container.innerHTML).toBe("");
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("lists and removes the copies a move back left in Lifer, and nothing else", async () => {
    delete (window as { __LIFER_APP__?: unknown }).__LIFER_APP__;
    replies = {
      library_backups: [
        { id: "2026-12-25 Lifer before move back", label: "x", bytes: 6e9, createdAt: 0 },
        { id: "other", label: "x", bytes: 6e9, createdAt: 0 },
      ],
    };
    confirm.mockResolvedValueOnce(true);
    show();
    expect(await screen.findByRole("heading", { name: "Library backups" })).toBeTruthy();
    expect(screen.getByText(/^Lifer before moving back, /)).toBeTruthy();
    expect(screen.getByText("Your Beaver library before it came over")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Move back|Bring it over/ })).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[1]);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("library_backup_remove", { id: "other" }));
  });
});
