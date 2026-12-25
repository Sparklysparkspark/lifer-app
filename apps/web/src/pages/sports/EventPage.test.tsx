// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LightboxSlide } from "../../components/Lightbox";

const get = vi.fn();
const patch = vi.fn(async () => ({}));
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: vi.fn(), put: vi.fn(), patch, delete: vi.fn() },
}));
vi.mock("../../components/PhotoGrid", () => ({
  default: ({ onOpen }: { onOpen: (i: number) => void }) => <button onClick={() => onOpen(0)}>open photo</button>,
}));
// The viewer as the page sets it up.
const viewer = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock("../../components/Lightbox", () => ({
  default: (props: Record<string, unknown>) => {
    viewer.props = props;
    return null;
  },
}));

const { default: EventPage } = await import("./EventPage");
const { ToastContext } = await import("../../hooks/useToast");

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
const event = {
  tripId: "e1",
  name: "Lions v Tigers",
  date: "2026-11-01",
  sport: "soccer",
  seasonId: "s1",
  startsAt: null,
  endsAt: null,
  venue: null,
  lat: null,
  lon: null,
  score: null,
  teams: [
    { teamId: "t1", side: "home", name: "Riverside Lions" },
    { teamId: "t2", side: "away", name: "Harbour Tigers" },
  ],
  photoCount: 1,
  firstTakenAt: null,
  lastTakenAt: null,
  coverPhotoId: null,
};
const photo = { captureId: "c1", photoId: "p1", domain: "sports", tags: ["Team|Riverside Lions"], takenAt: null };

afterEach(cleanup);

describe("EventPage viewer", () => {
  it("has the Gallery viewer's tag field, with the event's own teams first in the roster", async () => {
    get.mockImplementation((path: string) =>
      Promise.resolve(
        path.startsWith("/sports/events/")
          ? event
          : path.startsWith("/trips/")
            ? { items: [photo] }
            : path.startsWith("/sports/seasons")
              ? { items: [] }
              : { teams: [] },
      ),
    );
    render(
      <ToastContext.Provider value={toast}>
        <MemoryRouter initialEntries={["/sports/events/e1"]}>
          <Routes>
            <Route path="/sports/events/:id" element={<EventPage />} />
          </Routes>
        </MemoryRouter>
      </ToastContext.Provider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "open photo" }));
    const props = viewer.props!;
    expect(props.roster).toEqual({ firstTeamIds: ["t1", "t2"], seasonId: "s1" });
    expect(props.tagOptions).toEqual(["Team|Riverside Lions"]);
    const [slide] = props.slides as LightboxSlide[];
    expect(slide.tags).toEqual(["Team|Riverside Lions"]);
    slide.onTagsChange!(["Team|Riverside Lions", "Player|Sam Lee"]);
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/captures/c1/tags", { tags: ["Team|Riverside Lions", "Player|Sam Lee"] }),
    );
  });
});
