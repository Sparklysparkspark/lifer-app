// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useNearbySeaZones } from "./useNearbySeaZones";

const get = vi.fn();
vi.mock("../../api/client", () => ({ api: { get: (...a: unknown[]) => get(...a) } }));

afterEach(() => vi.useRealTimers());

describe("useNearbySeaZones", () => {
  it("leaves the zones unknown when they fail to load, and tries again later", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    get.mockRejectedValueOnce(new Error("offline"));
    const { result } = renderHook(() => useNearbySeaZones("r1", false));
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.known).toBe(false);

    get.mockResolvedValueOnce({ zones: [{ id: "z1", name: "Salish Sea", addedByYou: 0 }] });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(result.current.known).toBe(true));
    expect(result.current).toMatchObject({ failed: false, zones: [{ id: "z1" }] });
  });
});
