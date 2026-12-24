// @vitest-environment jsdom
import { act, render, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n";
import { ApiError } from "../api/client";

const post = vi.fn((..._a: unknown[]) => Promise.resolve({} as unknown));
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { post: (...a: unknown[]) => post(...a), get: vi.fn(async () => ({ tags: [] })) },
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
vi.mock("./useToast", () => ({ useToast: () => toast }));
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("../components/SpeciesPicker", () => ({
  default: ({ onSelect }: { onSelect: (s: unknown) => void }) => (
    <button onClick={() => onSelect({ id: "sp1", common_name: "Jay", scientific_name: "Cyanocitta" })}>pick</button>
  ),
}));

const { useMoveMode } = await import("./useMoveMode");
const { usePhotoEdits } = await import("./usePhotoEdits");

type ToastAction = { label: string; onClick: () => void };
const lastToast = () => toast.show.mock.calls.at(-1) as [string, { actions: ToastAction[] }];

describe("useMoveMode", () => {
  beforeEach(() => vi.clearAllMocks());

  it("moves 300 photos, counts what moved and undoes with the returned token", async () => {
    post.mockResolvedValueOnce({ moved: 312, undoToken: "tok", background: false });
    const reload = vi.fn();
    const { result } = renderHook(() => useMoveMode(reload));
    const ids = Array.from({ length: 300 }, (_, i) => `c${i}`);
    await act(() => result.current.move(ids, "general"));
    expect(post).toHaveBeenCalledWith("/captures/move-mode", { captureIds: ids, mode: "general" });
    expect(lastToast()[0]).toBe("312 photos moved to General");
    post.mockResolvedValueOnce({});
    await act(async () =>
      lastToast()[1]
        .actions.find((a) => a.label === "Undo")!
        .onClick(),
    );
    expect(post).toHaveBeenLastCalledWith("/captures/move-mode/undo", { undoToken: "tok" });
  });

  it("asks for a species when none is remembered, then moves with it", async () => {
    post.mockRejectedValueOnce(new ApiError(400, "pick one", "species_required"));
    const { result } = renderHook(() => useMoveMode(vi.fn()));
    await act(() => result.current.move(["c1"], "wildlife"));
    expect(toast.error).not.toHaveBeenCalled();
    render(<>{result.current.speciesDialog}</>);
    post.mockResolvedValueOnce({ moved: 1, undoToken: "t2", background: false });
    await act(async () => screen.getByText("pick").click());
    expect(post).toHaveBeenLastCalledWith("/captures/move-mode", {
      captureIds: ["c1"],
      mode: "wildlife",
      speciesId: "sp1",
    });
  });

  it("Correct the ID on a General photo moves it into Wildlife with that species and its undo token", async () => {
    post.mockResolvedValueOnce({ moved: 1, undoToken: "t3", background: false });
    const { result } = renderHook(() => usePhotoEdits({ reload: vi.fn() }));
    await act(() => result.current.reassign("c1", null, { id: "sp9", common_name: "Wren" } as never));
    expect(post).toHaveBeenCalledWith("/captures/move-mode", {
      captureIds: ["c1"],
      mode: "wildlife",
      speciesId: "sp9",
    });
    post.mockResolvedValueOnce({});
    await act(async () =>
      lastToast()[1]
        .actions.find((a) => a.label === "Undo")!
        .onClick(),
    );
    expect(post).toHaveBeenLastCalledWith("/captures/move-mode/undo", { undoToken: "t3" });
  });
});
