// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
const del = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: {
    get: (...a: unknown[]) => get(...a),
    post: (...a: unknown[]) => post(...a),
    put: vi.fn(),
    patch: vi.fn(),
    delete: (...a: unknown[]) => del(...a),
  },
}));

const { default: EventsPage } = await import("./EventsPage");
const { ToastContext } = await import("../../hooks/useToast");
const { default: i18n } = await import("../../i18n");
const { resetAccountCaches } = await import("../../lib/resource");

const LONG = "Regional Championship Semi-Final ".repeat(7).slice(0, 200).trim();
const event = (i: number, name = `Match ${i}`) => ({
  tripId: `e${i}`,
  name,
  date: "2026-11-01",
  sport: "soccer",
  seasonId: "s1",
  startsAt: null,
  endsAt: null,
  venue: "Riverside Park",
  lat: null,
  lon: null,
  score: "3-1",
  teams: [
    { teamId: "t1", side: "home", name: "Riverside Lions" },
    { teamId: "t2", side: "away", name: "Harbour Tigers" },
  ],
  photoCount: 12,
  firstTakenAt: null,
  lastTakenAt: null,
  coverPhotoId: null,
});
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
const seasons = { items: [{ id: "s1", sport: "soccer", name: "2026 Autumn League", startsOn: null, endsOn: null }] };

function answer(items: ReturnType<typeof event>[], total = items.length) {
  get.mockImplementation((path: string) =>
    Promise.resolve(path.startsWith("/sports/seasons") ? seasons : { items, total }),
  );
}

function renderPage() {
  return render(
    <ToastContext.Provider value={toast}>
      <MemoryRouter initialEntries={["/sports"]}>
        <Routes>
          <Route path="/import" element={<p>import page</p>} />
          <Route path="*" element={<EventsPage />} />
        </Routes>
      </MemoryRouter>
    </ToastContext.Provider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  resetAccountCaches();
  get.mockReset();
  post.mockReset();
  del.mockReset();
  toast.show.mockReset();
});
afterEach(cleanup);

describe("EventsPage", () => {
  it("shows the first page under its season and pages on request", async () => {
    answer(
      Array.from({ length: 100 }, (_, i) => event(i)),
      500,
    );
    renderPage();
    expect(await screen.findByRole("heading", { name: "2026 Autumn League" })).toBeTruthy();
    expect(screen.getAllByRole("link")).toHaveLength(100);
    expect(screen.getByText(i18n.t("sportsEvents.shown", { shown: "100", total: "500" }))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: i18n.t("sportsEvents.showMore") }));
    await waitFor(() => expect(get).toHaveBeenCalledWith(expect.stringContaining("offset=100")));
  });

  it("keeps a 200-character name whole in the tooltip and clamped on the card", async () => {
    answer([event(1, LONG)]);
    renderPage();
    const name = await screen.findByTitle(LONG);
    expect(name.closest("p")?.className).toContain("line-clamp-2");
  });

  it("offers one action when there are no events", async () => {
    answer([]);
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: i18n.t("nav.importPhotos") }));
    expect(await screen.findByText("import page")).toBeTruthy();
  });

  it("says why it could not load, with Retry", async () => {
    get.mockRejectedValue(new Error("offline"));
    renderPage();
    expect(await screen.findByText(i18n.t("sportsEvents.loadFailed"))).toBeTruthy();
    expect(screen.getByRole("button", { name: i18n.t("common.retry") })).toBeTruthy();
  });

  it("deletes from the card menu and offers Undo that recreates it", async () => {
    answer([event(1)]);
    del.mockResolvedValue({ ok: true });
    post.mockResolvedValue({ tripId: "e1" });
    renderPage();
    await screen.findByText("Match 1");
    fireEvent.click(screen.getByRole("button", { name: /more|menu|actions/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: i18n.t("common.delete") }));
    await waitFor(() => expect(toast.show).toHaveBeenCalled());
    expect(del).toHaveBeenCalledWith("/sports/events/e1");
    const undo = toast.show.mock.calls[0][1].actions[0];
    await undo.onClick();
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/sports/events",
        expect.objectContaining({ name: "Match 1", sport: "soccer" }),
      ),
    );
  });

  it("previews a calendar file, saves it as a job and offers Undo when it ends", async () => {
    answer([event(1)]);
    let status = { running: false, result: null as unknown };
    get.mockImplementation((path: string) =>
      Promise.resolve(
        path.startsWith("/sports/schedule/status")
          ? status
          : path.startsWith("/sports/seasons")
            ? seasons
            : { items: [event(1)], total: 1 },
      ),
    );
    post.mockImplementation((path: string) => {
      if (path === "/sports/schedule/preview")
        return Promise.resolve({
          events: [
            {
              name: LONG,
              venue: "Field 1",
              date: "2026-03-07",
              endDate: "2026-03-07",
              startsAt: "2026-03-07T18:00:00.000Z",
              endsAt: null,
              existing: false,
            },
            {
              name: "Match 1",
              venue: null,
              date: "2026-11-01",
              endDate: "2026-11-01",
              startsAt: null,
              endsAt: null,
              existing: true,
            },
          ],
          truncated: false,
          skipped: 1,
          problem: null,
        });
      if (path === "/sports/schedule/import") {
        status = { running: false, result: { created: 1, existing: 1, failed: 0, tripIds: ["n1"], seasonIds: [] } };
        return Promise.resolve({ ok: true });
      }
      return Promise.resolve({ removed: 1, kept: 0 });
    });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: i18n.t("sportsEvents.schedule.button") }));
    const input = document.querySelector<HTMLInputElement>('input[type="file"][accept*=".ics"]')!;
    fireEvent.change(input, { target: { files: [new File(["BEGIN:VCALENDAR"], "league.ics")] } });
    expect(await screen.findByText(LONG)).toBeTruthy();
    expect(screen.getByText(/Already added/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: i18n.t("sportsEvents.schedule.save", { count: 1 }) }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/sports/schedule/import", expect.objectContaining({ sport: "soccer" })),
    );
    await waitFor(() => expect(toast.show).toHaveBeenCalled());
    await toast.show.mock.calls[0][1].actions[0].onClick();
    await waitFor(() => expect(post).toHaveBeenCalledWith("/sports/schedule/undo", { tripIds: ["n1"], seasonIds: [] }));
  });
});
