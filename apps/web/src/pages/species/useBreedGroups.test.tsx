// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
const put = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { put: (...a: unknown[]) => put(...a) },
}));

const { saveBreed, useBreedGroups } = await import("./useBreedGroups");
import type { Breeds } from "./useBreedGroups";

const items = ["a", "b", "c", "d"].map((id) => ({ id }));
const breeds: Breeds = {
  kind: "dog",
  enabled: true,
  total: 150,
  photographed: 1,
  photos: [
    { captureId: "a", breed: "Whippet", suggested: false },
    { captureId: "b", breed: "Beagle", suggested: true },
    { captureId: "c", breed: "Mixed breed", suggested: false },
    { captureId: "d", breed: null, suggested: false },
  ],
};

describe("useBreedGroups", () => {
  it("groups by breed, then mixed breed, then photos with no breed, and offers to confirm suggestions", () => {
    const { result } = renderHook(() => useBreedGroups(items, breeds, vi.fn()));
    const groups = result.current!;
    expect(groups.map((g) => g.label)).toEqual(["Beagle (1 suggested)", "Whippet", "Mixed breed", "No breed yet"]);
    expect(groups[0].action).toBeTruthy();
    expect(groups[1].action).toBeUndefined();
  });

  it("is nothing while breeds are off", () => {
    const { result } = renderHook(() => useBreedGroups(items, { ...breeds, enabled: false }, vi.fn()));
    expect(result.current).toBeNull();
  });

  it("saves a breed on any number of photos, in requests the API accepts", async () => {
    put.mockResolvedValue({ ok: true });
    const ids = Array.from({ length: 6000 }, (_, i) => `p${i}`);
    await saveBreed("sp", ids, "Labrador Retriever");
    expect(put.mock.calls.map(([, body]) => body.captureIds.length)).toEqual([5000, 1000]);
  });
});
