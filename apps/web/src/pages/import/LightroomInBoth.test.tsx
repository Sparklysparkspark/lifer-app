// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JobPollOptions } from "../../hooks/useJobPoll";

const post = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { get: vi.fn(), post: (...a: unknown[]) => post(...a), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
vi.mock("../../hooks/useToast", () => ({ useToast: () => toast }));
const start = vi.fn();
let pollOptions: JobPollOptions<{ result?: unknown }> = {};
vi.mock("../../hooks/useJobPoll", () => ({
  useJobPoll: (_url: string, options: JobPollOptions<{ result?: unknown }>) => {
    pollOptions = options;
    return { status: null, start, starting: false, actionError: null };
  },
}));

const { default: LightroomInBoth } = await import("./LightroomInBoth");

const item = (n: number) => ({
  captureId: `c${n}`,
  photoId: `p${n}`,
  path: `/Lifer/Library/IMG_${n}.CR3`,
  lrPath: `/Volumes/Photos/2024/IMG_${n}.CR3`,
  managed: true,
  others: [],
});
const inBoth = {
  total: 3410,
  same: 3386,
  copy: 24,
  offline: 0,
  unsure: 0,
  double: 0,
  kept: 0,
  lists: { copy: [item(1), item(2)], offline: [], unsure: [], double: [] },
};

beforeEach(() => vi.clearAllMocks());

describe("LightroomInBoth", () => {
  it("sums up photos in both and links copies to Lightroom's files, with Undo", async () => {
    const onChanged = vi.fn();
    render(
      <MemoryRouter>
        <LightroomInBoth path="/c.lrcat" inBoth={inBoth} busy={false} onChanged={onChanged} />
      </MemoryRouter>,
    );
    expect(screen.getByText("3,410 photos")).toBeTruthy();
    expect(screen.getByText("3,386 the same file, 24 copies Lifer made, 0 unsure")).toBeTruthy();
    // Empty groups aren't shown.
    expect(screen.queryByText(/in Lifer twice/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Use Lightroom's files" }));
    expect(start).toHaveBeenCalledWith("/lightroom/in-both", { path: "/c.lrcat", action: "useLightroom" });

    pollOptions.onFinish!({ result: { action: "useLightroom", count: 24, batchId: "b1" } });
    expect(onChanged).toHaveBeenCalled();
    const [message, options] = toast.show.mock.calls[0];
    expect(message).toBe("Linked 24 photos to Lightroom's files.");
    post.mockResolvedValue({ ok: true });
    options.actions[0].onClick();
    expect(post).toHaveBeenCalledWith("/lightroom/in-both/undo", { batchId: "b1" });
  });

  it("lists a group's photos with both paths on request", () => {
    render(
      <MemoryRouter>
        <LightroomInBoth path="/c.lrcat" inBoth={inBoth} busy={false} onChanged={vi.fn()} />
      </MemoryRouter>,
    );
    expect(screen.queryByText("IMG_1.CR3")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show photos" }));
    expect(screen.getAllByText("IMG_1.CR3")).toHaveLength(2);
    expect(screen.getByText("The first 2 of 24.")).toBeTruthy();
  });
});
