// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n";
import type { JobPollOptions } from "../hooks/useJobPoll";

let jobStatus: unknown = null;
let options: JobPollOptions<never> = {};
const refresh = vi.fn();
vi.mock("../hooks/useJobPoll", () => ({
  useJobPoll: (_url: string | null, o: JobPollOptions<never>) => {
    options = o;
    return { status: jobStatus, refresh, cancel: vi.fn(), cancelling: false };
  },
}));
vi.mock("../hooks/useApplePhotosAvailable", () => ({ useApplePhotosAvailable: () => true }));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
vi.mock("../hooks/useToast", () => ({ useToast: () => toast }));

const { default: ApplePhotosTray, setApplePhotosDialogOpen } = await import("./ApplePhotosTray");

const send = (over: object) => ({
  running: false,
  finishedAt: 1,
  error: null,
  cancelled: false,
  phase: null,
  processed: 0,
  total: 0,
  mode: "send",
  photos: 3,
  found: 3,
  notFound: 0,
  added: 2,
  unchanged: 1,
  failed: 0,
  problem: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  jobStatus = null;
  setApplePhotosDialogOpen(false);
});
afterEach(cleanup);

describe("ApplePhotosTray", () => {
  it("shows a send's progress once its dialog is closed, and picks the job up then", () => {
    jobStatus = send({ running: true, finishedAt: null, phase: "sending", processed: 1, total: 3 });
    setApplePhotosDialogOpen(true);
    render(<ApplePhotosTray />);
    expect(screen.queryByRole("status")).toBeNull();
    act(() => setApplePhotosDialogOpen(false));
    expect(screen.getByRole("status", { name: "Send keywords to Apple Photos" })).toBeTruthy();
    expect(refresh).toHaveBeenCalled();
  });

  it("sums up a finished send in a toast, unless the dialog is showing it", () => {
    render(<ApplePhotosTray />);
    act(() => options.onFinish?.(send({}) as never));
    expect(toast.success).toHaveBeenCalledWith("Keywords updated on 2 photos. 1 photo already had them.");
    toast.success.mockClear();
    setApplePhotosDialogOpen(true);
    act(() => options.onFinish?.(send({}) as never));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps a toast up when some photos were skipped or failed", () => {
    render(<ApplePhotosTray />);
    act(() => options.onFinish?.(send({ notFound: 1, failed: 1 }) as never));
    expect(toast.show).toHaveBeenCalledWith(expect.stringContaining("1 photo couldn't be changed."), {
      tone: "info",
      durationMs: null,
    });
  });
});
