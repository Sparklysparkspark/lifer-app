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
