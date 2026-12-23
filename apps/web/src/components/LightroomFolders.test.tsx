// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (p: string, b: unknown) => post(p, b) },
}));
vi.mock("../hooks/useDeploymentMode", () => ({ useDeploymentMode: () => "desktop" }));

const { default: LightroomFolders } = await import("./LightroomFolders");
const { ToastContext } = await import("../hooks/useToast");

const CATALOG = "/Pictures/Main.lrcat";
// A lifted rule that had its drive: Undo puts it back with it.
const RULE = { path: "/photos", volumeId: "eeeeeeee-0000-4000-8000-000000000001", volumeRelativePath: "/photos" };
const narrow = { folders: ["/photos/2025/"], subfolders: true, collections: [] };
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };

describe("LightroomFolders", () => {
  it("Undo puts back the ignored folders a chosen one was narrowed out of, then the scope", async () => {
    get.mockResolvedValue({ path: CATALOG });
    post.mockImplementation((path: string) =>
      Promise.resolve(
        path === "/lightroom/tree"
          ? {
              folders: [{ path: "/photos/2025/", parent: null, name: "2025", count: 1, total: 1 }],
              collections: [],
              smartCollections: 0,
              scope: narrow,
            }
          : path === "/lightroom/scope"
            ? { unignored: [RULE], ignored: ["/photos/2024"] }
            : { ok: true },
      ),
    );
    render(
      <ToastContext.Provider value={toast}>
        <LightroomFolders />
      </ToastContext.Provider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Lightroom folders" }));
    await screen.findByText("2025");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(toast.show).toHaveBeenCalled());
    expect(toast.show.mock.calls.at(-1)![0]).toBe("Saved the Lightroom folders");
    // The catalogue's drive is unplugged by the time of Undo: Review's folders still come back.
    post.mockClear();
    post.mockImplementation((path: string) =>
      path === "/lightroom/scope" ? Promise.reject(new Error("unplugged")) : Promise.resolve({ ok: true }),
    );
    toast.show.mock.calls.at(-1)![1].actions[0].onClick();
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(3));
    expect(post.mock.calls).toEqual([
      ["/library/set-aside/folders/restore", { rules: [RULE] }],
      ["/library/set-aside/folders/unignore", { paths: ["/photos/2024"] }],
      ["/lightroom/scope", { path: CATALOG, scope: narrow, review: false }],
    ]);
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
  });

  it("Undo brings back thousands of folders in slices the server takes, in order", async () => {
    const many = Array.from({ length: 12_001 }, (_, i) => `/photos/2024/day-${i}`);
    get.mockResolvedValue({ path: CATALOG });
    post.mockImplementation((path: string) =>
      Promise.resolve(
        path === "/lightroom/tree"
          ? {
              folders: [{ path: "/photos/2025/", parent: null, name: "2025", count: 1, total: 1 }],
              collections: [],
              smartCollections: 0,
              scope: narrow,
            }
          : path === "/lightroom/scope"
            ? { unignored: [RULE], ignored: many }
            : { ok: true },
      ),
    );
    render(
      <ToastContext.Provider value={toast}>
        <LightroomFolders />
      </ToastContext.Provider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Lightroom folders" }));
    await screen.findByText("2025");
    toast.show.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(toast.show).toHaveBeenCalled());
    post.mockClear();
    toast.show.mock.calls.at(-1)![1].actions[0].onClick();
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(5));
    const unignored = post.mock.calls
      .filter(([p]) => p === "/library/set-aside/folders/unignore")
      .map(([, b]) => (b as { paths: string[] }).paths);
    expect(unignored.map((s) => s.length)).toEqual([5000, 5000, 2001]);
    expect(unignored.flat()).toEqual(many);
  });
});
