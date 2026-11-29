// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const get = vi.fn(async (path: string) => (path === "/species/sp-1" ? { captures: [] } : { rawFiles: [], counts: [] }));
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { get: (...a: unknown[]) => get(...(a as [string])) },
}));
const queue = { jobs: [], removals: [] };
vi.mock("../../lib/uploadQueue", () => ({ useUploadQueue: () => queue }));

const { useSpeciesDetail } = await import("./useSpeciesDetail");
const { notifyVersionChange } = await import("../../lib/photoVersions");

describe("useSpeciesDetail", () => {
  it("reads the species again when a photo's versions change, so a newly shown version appears", async () => {
    renderHook(() => useSpeciesDetail("sp-1", null));
    const detailReads = () => get.mock.calls.filter((c) => c[0] === "/species/sp-1").length;
    await waitFor(() => expect(detailReads()).toBeGreaterThan(0));
    const before = detailReads();
    act(() => notifyVersionChange());
    await waitFor(() => expect(detailReads()).toBe(before + 1));
  });
});
