// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.fn();
const get = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a) },
}));
const confirm = vi.fn();
vi.mock("./useConfirm", () => ({ useConfirm: () => confirm }));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
vi.mock("./useToast", () => ({ useToast: () => toast }));
const photosDeleted = vi.fn();
vi.mock("../lib/resource", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/resource")>()),
  photosDeleted: () => photosDeleted(),
}));

const { useDeleteCaptures } = await import("./useDeleteCaptures");

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;

function setup(selectMode = true, selected = ["a", "b"]) {
  const select = {
    selectMode,
    selectedIds: new Set(selected),
    setSelectedIds: vi.fn(),
    exit: vi.fn(),
  };
  const onDeleted = vi.fn();
  const reload = vi.fn();
  const { result } = renderHook(() => useDeleteCaptures({ select, onDeleted, reload }), { wrapper });
  return { result, select, onDeleted, reload };
}

beforeEach(() => {
  // The server trashes what it's asked to, unless a test says otherwise.
  post.mockReset().mockImplementation(async (_url: string, body: { captureIds: string[] }) => ({
    deleted: body.captureIds.length,
    trashedIds: body.captureIds,
  }));
  get.mockReset().mockResolvedValue({ versions: [] });
  confirm.mockReset().mockResolvedValue(true);
  photosDeleted.mockReset();
  Object.values(toast).forEach((f) => f.mockReset());
});

describe("useDeleteCaptures", () => {
  it("trashes the selection, leaves select mode and offers Undo", async () => {
    const { result, select, onDeleted, reload } = setup();
    await act(() => result.current.deleteSelected());
    expect(post).toHaveBeenCalledWith("/captures/batch-delete", { captureIds: ["a", "b"], deleteRaw: false });
    expect(photosDeleted).toHaveBeenCalledTimes(1);
    expect(select.exit).toHaveBeenCalled();
    expect(onDeleted).toHaveBeenCalledWith(["a", "b"]);
    const [message, options] = toast.show.mock.calls[0];
    expect(message).toBe("Moved 2 to Trash");

    const undo = options.actions.find((a: { label: string }) => a.label === "Undo");
    await act(async () => undo.onClick());
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    expect(post).toHaveBeenCalledWith("/trash/restore", { captureIds: ["a", "b"] });
    expect(photosDeleted).toHaveBeenCalledTimes(2);
  });

  it("deletes one photo with its RAW and drops it from the selection", async () => {
    const { result, select, onDeleted } = setup(false, []);
    await act(() => result.current.deletePhoto("c", true));
    expect(post).toHaveBeenCalledWith("/captures/batch-delete", { captureIds: ["c"], deleteRaw: true });
    expect(select.setSelectedIds).toHaveBeenCalled();
    expect(select.exit).not.toHaveBeenCalled();
    expect(onDeleted).toHaveBeenCalledWith(["c"]);
    expect(toast.show.mock.calls[0][0]).toBe("Moved to Trash");
  });

  it("moves photos marked not wildlife to Trash, asking the server to leave their files out", async () => {
    post.mockImplementationOnce(async (_url: string, body: { captureIds: string[] }) => ({
      deleted: body.captureIds.length,
      trashedIds: body.captureIds,
      leftOut: { contentHashes: ["h-a"], fingerprints: ["f-a"] },
    }));
    const { result, select, onDeleted } = setup();
    await act(() => result.current.notWildlifeSelected());
    expect(post).toHaveBeenCalledWith("/captures/batch-delete", {
      captureIds: ["a", "b"],
      deleteRaw: false,
      notWildlife: true,
    });
    expect(select.exit).toHaveBeenCalled();
    expect(onDeleted).toHaveBeenCalledWith(["a", "b"]);
    expect(toast.show.mock.calls[0][0]).toBe("Moved 2 to Trash as not wildlife");
    // Undo forgets what it recorded too, so the files can be imported again.
    post.mockResolvedValueOnce({ restored: 2, skipped: 0 });
    const undo = toast.show.mock.calls[0][1].actions.find((a: { label: string }) => a.label === "Undo");
    await act(async () => undo.onClick());
    await vi.waitFor(() =>
      expect(post).toHaveBeenCalledWith("/trash/restore", {
        captureIds: ["a", "b"],
        leftOut: { contentHashes: ["h-a"], fingerprints: ["f-a"] },
      }),
    );

    await act(() => result.current.notWildlifePhoto("c"));
    expect(post).toHaveBeenLastCalledWith("/captures/batch-delete", {
      captureIds: ["c"],
      deleteRaw: false,
      notWildlife: true,
    });
    expect(toast.show.mock.calls[1][0]).toBe("Moved to Trash as not wildlife");
  });

  it("says so on failure and changes nothing", async () => {
    post.mockRejectedValueOnce(new TypeError("x is not a function"));
    const { result, select, onDeleted } = setup();
    await act(() => result.current.deleteSelected());
    expect(toast.error).toHaveBeenCalledWith("Couldn't delete those photos");
    expect(photosDeleted).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
    expect(select.exit).not.toHaveBeenCalled();
    expect(toast.show).not.toHaveBeenCalled();
  });

  it("ignores a second delete while the first is in flight", async () => {
    let finish!: () => void;
    post.mockReturnValueOnce(new Promise((r) => (finish = () => r({ deleted: 2, trashedIds: ["a", "b"] }))));
    const { result } = setup();
    await act(async () => {
      const first = result.current.deleteSelected();
      void result.current.deleteSelected();
      finish();
      await first;
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect(photosDeleted).toHaveBeenCalledTimes(1);
  });

  it("sends a big selection in chunks and counts what the server trashed", async () => {
    const ids = Array.from({ length: 1200 }, (_, i) => `p${i}`);
    post.mockImplementation(async (_url: string, body: { captureIds: string[] }) => ({
      deleted: body.captureIds.length - 1,
      trashedIds: body.captureIds.slice(1),
    }));
    const { result } = setup(true, ids);
    await act(() => result.current.deleteSelected());
    expect(post.mock.calls.map((c) => c[1].captureIds.length)).toEqual([500, 500, 200]);
    expect(toast.show.mock.calls[0][0]).toBe("Moved 1,197 to Trash");
  });

  it("Undo after a big Not wildlife sends each chunk's own left-out files with it", async () => {
    const ids = Array.from({ length: 1200 }, (_, i) => `p${i}`);
    post.mockImplementation(async (_url: string, body: { captureIds: string[] }) => ({
      deleted: body.captureIds.length,
      trashedIds: body.captureIds,
      leftOut: { contentHashes: body.captureIds.map((id) => `h-${id}`), fingerprints: [] },
    }));
    const { result } = setup(true, ids);
    await act(() => result.current.notWildlifeSelected());
    post.mockClear().mockResolvedValue({ restored: 1, skipped: 0 });
    const undo = toast.show.mock.calls[0][1].actions.find((a: { label: string }) => a.label === "Undo");
    await act(async () => undo.onClick());
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(3));
    for (const [url, body] of post.mock.calls) {
      expect(url).toBe("/trash/restore");
      expect(body.leftOut.contentHashes).toEqual(body.captureIds.map((id: string) => `h-${id}`));
    }
  });

  it("does nothing outside select mode", async () => {
    const { result } = setup(false);
    await act(() => result.current.deleteSelected());
    expect(post).not.toHaveBeenCalled();
  });

  const version = (captureId: string, more: object = {}) => ({
    captureId,
    photoId: null,
    width: null,
    height: null,
    label: null,
    labelKind: "edit",
    labelSize: null,
    fileName: `${captureId}.jpg`,
    isGroup: false,
    shown: false,
    rawOnly: false,
    identicalCopy: false,
    ...more,
  });

  it("keeps a photo on screen when only its edit went and its RAW stayed, and Undo puts back the edit", async () => {
    post.mockImplementationOnce(async () => ({ deleted: 1, trashedIds: ["edit"] }));
    const { result, onDeleted, reload } = setup(false, []);
    await act(() => result.current.deletePhoto("raw-photo"));
    expect(onDeleted).toHaveBeenCalledWith([]);
    expect(reload).toHaveBeenCalled();
    const undo = toast.show.mock.calls[0][1].actions.find((a: { label: string }) => a.label === "Undo");
    await act(async () => undo.onClick());
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith("/trash/restore", { captureIds: ["edit"] }));
  });

  it("asks which versions to delete when a photo has several, keeping its RAW unless asked", async () => {
    get.mockResolvedValueOnce({
      versions: [
        version("raw", { isGroup: true, rawOnly: true, labelKind: "raw" }),
        version("edit1", { shown: true }),
        version("edit2", { labelKind: "bw" }),
      ],
    });
    const { result } = setup(false, []);
    await act(() => result.current.deletePhoto("raw"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0].title).toBe("Delete this photo's 2 versions?");
    expect(post).toHaveBeenCalledWith("/captures/batch-delete", { captureIds: ["edit1", "edit2"], deleteRaw: false });
  });

  it("deletes nothing when the versions question is cancelled", async () => {
    get.mockResolvedValueOnce({ versions: [version("a", { isGroup: true }), version("b")] });
    confirm.mockResolvedValueOnce(false);
    const { result } = setup(false, []);
    await act(() => result.current.deletePhoto("a"));
    expect(post).not.toHaveBeenCalled();
  });
});
