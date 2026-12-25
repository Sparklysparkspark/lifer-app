// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
}));
vi.mock("../hooks/useModes", () => ({ useModes: () => ["general", "sports"] }));

const { default: ScheduleImportTray, SCHEDULE_STARTED, useScheduleShownInPage } = await import("./ScheduleImportTray");
const { ToastContext } = await import("../hooks/useToast");
const { default: i18n } = await import("../i18n");

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
const running = { running: true, phase: "events", processed: 3, total: 40, error: null, result: null };
let status: object;

function Page() {
  useScheduleShownInPage();
  return null;
}

const renderTray = (page = false) =>
  render(
    <ToastContext.Provider value={toast}>
      <MemoryRouter>
        <ScheduleImportTray />
        {page && <Page />}
      </MemoryRouter>
    </ToastContext.Provider>,
  );

beforeEach(() => {
  status = running;
  get.mockImplementation(async () => status);
  post.mockResolvedValue({ cancelled: true });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ScheduleImportTray", () => {
  it("follows a schedule off the Events page with Cancel, and toasts its end with Undo", async () => {
    renderTray();
    expect(await screen.findByRole("status", { name: i18n.t("sportsEvents.schedule.progress") })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: i18n.t("common.cancel") }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/sports/schedule/cancel", {}));

    status = {
      running: false,
      error: null,
      result: { created: 2, existing: 0, failed: 0, tripIds: ["a", "b"], seasonIds: ["s"] },
    };
    await waitFor(() => expect(toast.show).toHaveBeenCalled(), { timeout: 3000 });
    expect(screen.queryByRole("status")).toBeNull();
    const undo = toast.show.mock.calls[0][1].actions.find((a: { label: string }) => a.label === i18n.t("common.undo"));
    await undo.onClick();
    expect(post).toHaveBeenCalledWith("/sports/schedule/undo", { tripIds: ["a", "b"], seasonIds: ["s"] });
  });

  it("stays quiet and leaves the toast to the Events page while it shows", async () => {
    status = { running: false, error: null, result: null };
    renderTray(true);
    status = running;
    act(() => void window.dispatchEvent(new Event(SCHEDULE_STARTED)));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    status = { running: false, cancelled: true, error: null, result: null };
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(2), { timeout: 3000 });
    expect(screen.queryByRole("status")).toBeNull();
    expect(toast.show).not.toHaveBeenCalled();
  });
});
