// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const patch = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), patch: (...a: unknown[]) => patch(...a) },
}));
vi.mock("./useToast", () => ({ useToast: () => ({ error: vi.fn(), show: vi.fn(), success: vi.fn() }) }));

const { useLibrarySlides } = await import("./useLibrarySlides");

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;
const mine = {
  photoId: "p1",
  captureId: "c1",
  speciesId: "s1",
  commonName: "Osprey",
  qualityRating: 2,
  tags: ["fishing"],
  takenAt: null,
};
const plain = (url: string) => ({ url, caption: "Catalog photo" });

beforeEach(() => {
  get.mockReset().mockResolvedValue({ items: [mine] });
  patch.mockReset().mockResolvedValue({});
});

describe("useLibrarySlides", () => {
  it("gives your own photos the standard controls and leaves catalog photos as they are", async () => {
    const onChanged = vi.fn();
    const ids = ["p1", ""];
    const slides = [plain("/a"), plain("/ref")];
    const { result } = renderHook(() => useLibrarySlides(ids, slides, onChanged), { wrapper });
    await waitFor(() => expect(result.current[0]?.photo).toBeTruthy());
    expect(get.mock.calls[0][0]).toContain("photoId=p1");
    expect(get.mock.calls[0][0]).not.toContain("photoId=&");
    const [own, catalog] = result.current;
    expect(own.rating).toBe(2);
    expect(own.tags).toEqual(["fishing"]);
    expect(own.onReassign).toBeTruthy();
    expect(own.onDeleted).toBeTruthy();
    expect(catalog).toBe(slides[1]);

    // A rating saves and refreshes the page; a deleted photo leaves the viewer.
    await act(async () => own.onRate!(4));
    expect(patch).toHaveBeenCalledWith("/captures/c1/rating", { rating: 4 });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(result.current[0].rating).toBe(4);
    act(() => result.current[0].onDeleted!());
    expect(result.current).toEqual([slides[1]]);
  });
});
