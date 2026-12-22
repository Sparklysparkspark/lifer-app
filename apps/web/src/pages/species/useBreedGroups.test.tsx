// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useBreedGroups, type Breeds } from "./useBreedGroups";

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
});
