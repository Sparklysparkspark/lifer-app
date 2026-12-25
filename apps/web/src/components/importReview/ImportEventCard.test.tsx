// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ToastContext, type ToastApi } from "../../hooks/useToast";
import ImportEventCard from "./ImportEventCard";
import { useImportEvents } from "./useImportEvents";

const post = vi.fn();
const del = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { post: (...a: unknown[]) => post(...a), delete: (...a: unknown[]) => del(...a) },
}));

const toast: ToastApi = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
const photos = ["a", "b", "c"].map((key, i) => ({ key, takenAt: `2026-03-14T1${i}:00:00Z` }));
const newEvents = [
  {
    photoKeys: ["a", "b", "c"],
    venue: "Riverside Park with a very long name ".repeat(4),
    lat: null,
    lon: null,
    sport: "soccer",
    teams: [],
  },
];
const stage = vi.fn();
let selected = new Set<string>();

function Harness() {
  const events = useImportEvents({ photos, enabled: true, stage });
  return <ImportEventCard events={events} selected={selected} />;
}
const wrap = () =>
  render(
    <ToastContext.Provider value={toast}>
      <Harness />
    </ToastContext.Provider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  selected = new Set();
  post.mockImplementation((path: string) =>
    Promise.resolve(path === "/trips/import-suggestions" ? { groups: [], events: [], newEvents } : { tripId: "ev-1" }),
  );
  del.mockResolvedValue({});
});

it("offers the event, and makes it only on Create event", async () => {
  wrap();
  await screen.findByText(/New event:/);
  expect(post.mock.calls.some((c) => c[0] === "/sports/events")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Create event" }));
  await waitFor(() => expect(stage).toHaveBeenCalledWith(["a", "b", "c"], { tripId: "ev-1" }));
  const made = post.mock.calls.find((c) => c[0] === "/sports/events")![1];
  expect(made).toMatchObject({ date: "2026-03-14", sport: "soccer" });
});

it("splits at a selected photo, and Undo puts it back", async () => {
  selected = new Set(["b"]);
  wrap();
  await screen.findByText(/New event:/);
  fireEvent.click(screen.getByRole("button", { name: "Split at selected photo" }));
  expect(await screen.findAllByText(/New event:/)).toHaveLength(2);
  (toast.show as ReturnType<typeof vi.fn>).mock.calls[0][1].actions[0].onClick();
  await waitFor(() => expect(screen.getAllByText(/New event:/)).toHaveLength(1));
});

it("offers an existing event as Add to, one click with Undo, and sends the clock fix", async () => {
  post.mockImplementation((path: string) =>
    Promise.resolve(
      path === "/trips/import-suggestions"
        ? { groups: [], events: [{ id: "ev-9", name: "Cup final", photoKeys: ["a", "b"] }], newEvents: [] }
        : {},
    ),
  );
  wrap();
  fireEvent.click(await screen.findByRole("button", { name: "Add to event: Cup final" }));
  expect(stage).toHaveBeenCalledWith(["a", "b"], { tripId: "ev-9" });
  expect(del).not.toHaveBeenCalled();
  (toast.show as ReturnType<typeof vi.fn>).mock.calls[0][1].actions[0].onClick();
  expect(stage).toHaveBeenLastCalledWith(["a", "b"], { tripId: null });
  expect(del).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("combobox", { name: "Camera clock" }), { target: { value: "2" } });
  await waitFor(() => expect(post.mock.calls.at(-1)![1]).toMatchObject({ clockOffsetMinutes: 120 }));
});

it("holds up with 5,000 photos across 40 events", async () => {
  const many = Array.from({ length: 5000 }, (_, i) => ({
    key: `p${i}`,
    takenAt: new Date(Date.UTC(2026, 0, 1 + Math.floor(i / 125), 12, i % 125)).toISOString(),
  }));
  post.mockImplementation(() =>
    Promise.resolve({
      groups: [],
      events: Array.from({ length: 40 }, (_, e) => ({
        id: `e${e}`,
        name: `Event ${e}`,
        photoKeys: many.slice(e * 125, e * 125 + 125).map((p) => p.key),
      })),
      newEvents: [],
    }),
  );
  function Big() {
    const events = useImportEvents({ photos: many, enabled: true, stage });
    return <ImportEventCard events={events} selected={selected} />;
  }
  const t0 = performance.now();
  render(
    <ToastContext.Provider value={toast}>
      <Big />
    </ToastContext.Provider>,
  );
  await screen.findByRole("button", { name: "Add to event: Event 0" });
  expect(screen.getAllByRole("button", { name: /^Add to event/ })).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Show 37 more events" }));
  expect(screen.getAllByRole("button", { name: /^Add to event/ })).toHaveLength(40);
  expect(performance.now() - t0).toBeLessThan(5000);
});
