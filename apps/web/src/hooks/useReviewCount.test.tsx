// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("../api/client", () => ({ api: { get: (...a: unknown[]) => get(...a) } }));

import { holdReviewCount, refreshReviewCount, useReviewCount } from "./useReviewCount";

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;

describe("useReviewCount", () => {
  it("drops decided photos at once, holds them past stale reads, and re-reads before letting go", async () => {
    get.mockResolvedValue({ count: 10, setAside: 50 });
    const { result } = renderHook(useReviewCount, { wrapper });
    await vi.waitFor(() => expect(result.current).toBe(60));

    let release!: (reread: boolean) => void;
    act(() => void (release = holdReviewCount(50)));
    expect(result.current).toBe(10);
    // The server still counts them: a page change doesn't read it.
    get.mockClear();
    refreshReviewCount();
    expect(get).not.toHaveBeenCalled();

    get.mockResolvedValue({ count: 10, setAside: 0 });
    await act(async () => release(true));
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    expect(result.current).toBe(10);

    // Undo gives them back without a read.
    act(() => void holdReviewCount(5)(false));
    expect(result.current).toBe(10);
  });
});
