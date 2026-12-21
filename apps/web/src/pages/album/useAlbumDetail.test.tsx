// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAlbumDetail } from "./useAlbumDetail";

const patch = vi.fn((..._args: unknown[]) => Promise.resolve({}));
vi.mock("../../api/client", async (orig) => ({
  ...(await orig<typeof import("../../api/client")>()),
  api: { patch: (...args: unknown[]) => patch(...args), get: vi.fn(), post: vi.fn(), delete: vi.fn() },
}));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ error: vi.fn(), success: vi.fn(), show: vi.fn() }) }));
const album = { id: "a1", coverPicked: false, coverPhotoId: "p1" };
vi.mock("../../lib/resource", () => ({
  useApiResource: (path: string | null) => ({
    data: path?.startsWith("/albums/a1") && !path.endsWith("/species") ? album : null,
    error: null,
    setData: vi.fn(),
    reload: vi.fn(),
  }),
}));

describe("useAlbumDetail", () => {
  it("pins an automatic cover before cropping it, so the crop has a photo to belong to", async () => {
    const { result } = renderHook(() => useAlbumDetail("a1", "photos" as never));
    await act(() => result.current.saveCoverCrop({ x: 10, y: 10, size: 50 }));
    expect(patch.mock.calls).toEqual([
      ["/albums/a1", { coverPhotoId: "p1" }],
      ["/albums/a1/cover-crop", { x: 10, y: 10, size: 50 }],
    ]);
  });
});
