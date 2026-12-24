// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.fn();
const get = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
}));
vi.mock("../../hooks/useReviewCount", () => ({ refreshReviewCount: vi.fn() }));

const { useAddAsGeneral } = await import("./setAside");
const { ToastContext } = await import("../../hooks/useToast");
const toast = { show: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() };
const wrapper = ({ children }: { children: ReactNode }) => (
  <ToastContext.Provider value={toast}>{children}</ToastContext.Provider>
);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("useAddAsGeneral", () => {
  it("sends ids 500 at a time, waits for the job, then offers an Undo for every batch", async () => {
    let batch = 0;
    post.mockImplementation(async (url: string) => (url.endsWith("/undo") ? {} : { batchId: `b${++batch}` }));
    get
      .mockResolvedValueOnce({ running: true })
      .mockResolvedValueOnce({ running: true })
      .mockResolvedValueOnce({ running: false, added: 1201 });
    const onChanged = vi.fn();
    const { result } = renderHook(() => useAddAsGeneral(onChanged), { wrapper });
    const ids = Array.from({ length: 1201 }, (_, i) => `id${i}`);

    let done!: Promise<void>;
    act(() => {
      done = result.current.add({ ids });
    });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    await act(() => done);

    const sent = post.mock.calls.map(([, body]) => (body as { ids: string[] }).ids);
    expect(sent.map((s) => s.length)).toEqual([500, 500, 201]);
    expect(sent.flat()).toEqual(ids);
    expect(get).toHaveBeenCalledTimes(3);
    expect(result.current.adding).toBe(false);
    const [message, options] = toast.show.mock.calls[0] as [string, { actions: { onClick(): void }[] }];
    expect(message).toBe("1,201 photos added as General photos");

    post.mockClear();
    options.actions[0].onClick();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(post.mock.calls.map(([url]) => url)).toEqual(
      ["b1", "b2", "b3"].map((b) => `/library/set-aside/import-anyway/${b}/undo`),
    );
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it("sends a whole group in one call and says so when the job fails", async () => {
    post.mockResolvedValue({ batchId: null });
    get.mockResolvedValue({ running: false, error: "The library drive isn't connected" });
    const { result } = renderHook(() => useAddAsGeneral(vi.fn()), { wrapper });
    await act(() => result.current.add({ kind: "notWildlife" }));
    expect(post).toHaveBeenCalledWith("/library/set-aside/add-as-general", { kind: "notWildlife" });
    expect(toast.error).toHaveBeenCalledWith("The library drive isn't connected");
    expect(toast.show).not.toHaveBeenCalled();
  });
});
