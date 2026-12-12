// @vitest-environment jsdom
// Sightings held back because they may already be on iNaturalist: never a dead end.
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ToastAction } from "../components/Toast";

const get = vi.fn();
const post = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
}));
const toast = {
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  show: vi.fn((_message: string, _opts?: { tone?: string; durationMs?: number | null; actions?: ToastAction[] }) => 7),
  dismiss: vi.fn(),
  update: vi.fn(),
};
vi.mock("./useToast", () => ({ useToast: () => toast }));
const navigate = vi.fn();
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}));
vi.mock("../lib/openExternal", () => ({ openExternal: vi.fn() }));

const { useSendToInat, MAYBE_ON_INAT_PATH } = await import("./useSendToInat");

const done = (result: object) => ({
  running: false,
  error: null,
  result: {
    sent: 0,
    linked: 0,
    incomplete: 0,
    skipped: 0,
    failed: 0,
    maybeOnInat: [],
    editUrl: null,
    error: null,
    code: null,
    ...result,
  },
});
const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  get.mockReset();
  post.mockReset().mockResolvedValue({ ok: true });
  navigate.mockReset();
  Object.values(toast).forEach((f) => f.mockReset());
  toast.show.mockReturnValue(7);
});

async function run(send: () => Promise<boolean>) {
  let out = false;
  await act(async () => {
    const p = send();
    await vi.advanceTimersByTimeAsync(1500);
    out = await p;
  });
  return out;
}

describe("useSendToInat", () => {
  it("offers Check Maybe on iNaturalist and Send anyway for held sightings, and only Send anyway skips the check", async () => {
    get.mockResolvedValue(done({ maybeOnInat: [["a", "b"]] }));
    const { result } = renderHook(() => useSendToInat(), { wrapper });
    await run(() => result.current(["a", "b"]));
    expect(post).toHaveBeenCalledWith("/inaturalist/observations/batch", { captureIds: ["a", "b"] });
    const [message, opts] = toast.show.mock.calls.at(-1)!;
    expect(message).toBe("This looks like it may already be on iNaturalist.");
    expect(toast.error).not.toHaveBeenCalled();
    const [check, anyway] = opts!.actions!;
    expect([check.label, anyway.label]).toEqual(["Check Maybe on iNaturalist", "Send anyway"]);
    check.onClick();
    expect(navigate).toHaveBeenCalledWith(MAYBE_ON_INAT_PATH);
    get.mockResolvedValue(done({ sent: 1 }));
    await act(async () => {
      anyway.onClick();
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(post).toHaveBeenLastCalledWith("/inaturalist/observations/batch", {
      groups: [["a", "b"]],
      ignoreExistingGuard: true,
    });
  });

  it("hands held sightings to the page when it shows them in place", async () => {
    get.mockResolvedValue(done({ maybeOnInat: [["a"]] }));
    const onMaybeOnInat = vi.fn();
    const { result } = renderHook(() => useSendToInat(), { wrapper });
    await run(() => result.current({ groups: [["a"]] }, { onMaybeOnInat }));
    expect(onMaybeOnInat).toHaveBeenCalledWith([["a"]]);
    expect(toast.show).not.toHaveBeenCalledWith("This looks like it may already be on iNaturalist.", expect.anything());
  });

  it("asks for a fresh iNaturalist sign-in with a Sign in button, never iNaturalist's own words", async () => {
    get.mockImplementation(async (path: string) =>
      path === "/inaturalist/status"
        ? { available: true, connected: true, username: "u", signInLost: true }
        : done({ failed: 3, error: "Sign in to iNaturalist again to keep sending.", code: "inat_sign_in" }),
    );
    const { result } = renderHook(() => useSendToInat(), { wrapper });
    expect(await run(() => result.current(["a"]))).toBe(false);
    const [message, opts] = toast.show.mock.calls.at(-1)!;
    expect(message).toBe("Sign in to iNaturalist again to keep sending.");
    expect(opts).toMatchObject({ tone: "error", durationMs: null });
    expect(opts!.actions!.map((a) => a.label)).toEqual(["Sign in"]);
    post.mockResolvedValue({ authorizeUrl: "https://www.inaturalist.org/oauth/authorize?x" });
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await act(async () => opts!.actions![0].onClick());
    expect(post).toHaveBeenLastCalledWith("/inaturalist/connect");
    expect(open).toHaveBeenCalled();
  });

  it("counts the sightings while sending", async () => {
    get
      .mockResolvedValueOnce({ running: true, processed: 12, total: 40, result: null })
      .mockResolvedValue(done({ sent: 40 }));
    const { result } = renderHook(() => useSendToInat(), { wrapper });
    await act(async () => {
      const p = result.current({ groups: [["a"]] });
      await vi.advanceTimersByTimeAsync(2500);
      await p;
    });
    expect(toast.update).toHaveBeenCalledWith(7, "Sending 12 of 40 to iNaturalist...");
    expect(toast.success).toHaveBeenCalledWith("Sent 40 sightings to iNaturalist.");
  });

  it("rides out a dropped status check and still reports the result", async () => {
    get.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(done({ sent: 3 }));
    const { result } = renderHook(() => useSendToInat(), { wrapper });
    await act(async () => {
      const p = result.current({ groups: [["a"]] });
      await vi.advanceTimersByTimeAsync(2500);
      await p;
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith("Sent 3 sightings to iNaturalist.");
  });

  it("picks up a send that finished while the window reloaded, once", async () => {
    get.mockResolvedValue({ ...done({ sent: 2 }), finishedAt: Date.now() - 1000 });
    const { result } = renderHook(() => useSendToInat(), { wrapper });
    await act(async () => void (await result.current.resume()));
    expect(toast.success).toHaveBeenCalledWith("Sent 2 sightings to iNaturalist.");
    toast.success.mockReset();
    await act(async () => void (await result.current.resume()));
    expect(toast.success).not.toHaveBeenCalled();
  });
});
