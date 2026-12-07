// @vitest-environment jsdom
// The "finish signing in" hint never outlives the sign-in: it ends on its own, or on Cancel.
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { get: vi.fn(async () => ({ available: true, connected: false, username: null })), post },
}));

const { useInatConnect } = await import("./useInatConnect");

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  post.mockResolvedValue({ authorizeUrl: "https://www.inaturalist.org/oauth/authorize?x" });
  vi.spyOn(window, "open").mockReturnValue(null);
});
afterEach(() => vi.useRealTimers());

async function started() {
  const hook = renderHook(() => useInatConnect());
  await act(async () => hook.result.current.connect());
  expect(hook.result.current.waiting).toBe(true);
  return hook;
}

describe("useInatConnect", () => {
  it("stops waiting once the sign-in can no longer finish", async () => {
    const { result } = await started();
    await act(async () => void (await vi.advanceTimersByTimeAsync(10 * 60 * 1000)));
    expect(result.current.waiting).toBe(false);
  });

  it("stops waiting on Cancel", async () => {
    const { result } = await started();
    act(() => result.current.cancel());
    expect(result.current.waiting).toBe(false);
  });
});
