// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../hooks/useDeploymentMode", () => ({ useServerInfo: () => ({ dataDir: "/Users/me/Pictures/Lifer" }) }));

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
let replies: Record<string, unknown>;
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

beforeEach(() => {
  Object.assign(window, { __TAURI__: { core: { invoke } }, __LIFER_APP__: "beaver" });
  replies = { bring_over_find: found, bring_over_status: idle, library_backups: [] };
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
    fireEvent.click(button);
    await waitFor(() => expect(invoke.mock.calls.filter(([c]) => c === "bring_over_start")).toHaveLength(1));
  });

  it("says why it is blocked, with Check again", async () => {
    replies.bring_over_find = { ...found, blocked: "updating" };
    show();
    expect(await screen.findByText(/Open Lifer once to finish its update/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Bring it over" })).toBeNull();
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

  it("says merging comes later when the copy waits at ready", async () => {
    replies.bring_over_status = { ...idle, phase: "ready", fraction: 1 };
    show();
    expect(await screen.findByText(/comes in a later update/)).toBeTruthy();
  });

  it("when done, shows the date and Move back", async () => {
    replies = {
      bring_over_find: null,
      bring_over_status: { ...idle, phase: "done", summary: { broughtOverAt: 1766620800 } },
      library_backups: [],
    };
    show();
    expect(await screen.findByText(/Brought over on/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Move back to Lifer" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("handover_move_back", undefined));
  });

  it("removes a backup only after the confirm", async () => {
    replies = {
      bring_over_find: null,
      bring_over_status: idle,
      library_backups: [{ id: "b1", label: "2026-12-25 Beaver before bring-over", bytes: 1024, createdAt: 0 }],
    };
    confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    show();
    const remove = await screen.findByRole("button", { name: "Remove" });
    fireEvent.click(remove);
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(invoke).not.toHaveBeenCalledWith("library_backup_remove", expect.anything());
    fireEvent.click(remove);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("library_backup_remove", { id: "b1" }));
  });

  it("renders nothing in the Lifer build or a browser", async () => {
    delete (window as { __LIFER_APP__?: unknown }).__LIFER_APP__;
    const { container } = render(<BringOverGroup />);
    delete (window as { __TAURI__?: unknown }).__TAURI__;
    Object.assign(window, { __LIFER_APP__: "beaver" });
    const browser = render(<BringOverGroup />);
    await new Promise((r) => setTimeout(r, 0));
    expect(container.innerHTML).toBe("");
    expect(browser.container.innerHTML).toBe("");
    expect(invoke).not.toHaveBeenCalled();
  });
});
