// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { useGalleryEdits } from "./useGalleryEdits";
import type { GalleryItem } from "./types";

const patch = vi.fn((..._args: unknown[]) => Promise.resolve({}));
vi.mock("../../api/client", async (orig) => ({
  ...(await orig<typeof import("../../api/client")>()),
  api: { patch: (...args: unknown[]) => patch(...args), get: vi.fn(), post: vi.fn(), delete: vi.fn() },
}));
vi.mock("../../hooks/useToast", () => ({
  useToast: () => ({ show: vi.fn(), error: vi.fn(), success: vi.fn() }),
}));

describe("useGalleryEdits", () => {
  it("adds bulk tags to the loaded photos, so a later single-photo edit keeps them", async () => {
    let items: GalleryItem[] | null = [
      { captureId: "a", tags: ["old"] },
      { captureId: "b", tags: [] },
      { captureId: "c", tags: [] },
    ] as unknown as GalleryItem[];
    const setItems = vi.fn((next: unknown) => {
      items = typeof next === "function" ? (next as (p: typeof items) => typeof items)(items) : (next as typeof items);
    });
    const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;
    const { result } = renderHook(
      () =>
        useGalleryEdits({
          items,
          setItems,
          setTotal: vi.fn(),
          load: vi.fn(),
          loadRef: { current: vi.fn() },
          select: { selectMode: true, selectedIds: new Set(["a", "b"]), exit: vi.fn() } as never,
          targetAlbumId: null,
          goBack: vi.fn() as never,
          closeMenu: vi.fn(),
          tagOptions: [],
          setTagOptions: vi.fn(),
          refreshHiddenCount: vi.fn(),
          fetchOriginals: vi.fn(),
        }),
      { wrapper },
    );
    act(() => result.current.bulk.changeTags(["heron"]));
    await waitFor(() => expect(items?.map((i) => i.tags)).toEqual([["old", "heron"], ["heron"], []]));
    expect(patch).toHaveBeenCalledWith("/captures/tags", { captureIds: ["a", "b"], tags: ["heron"] });
  });
});
