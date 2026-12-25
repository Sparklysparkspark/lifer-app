// @vitest-environment jsdom
import { createRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Link } from "./axes";

const get = vi.fn();
const post = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), patch: vi.fn() },
}));

const { default: VehicleChips } = await import("./VehicleChips");
const { acceptable, detailChips } = await import("./axes");
const { ToastContext } = await import("../../hooks/useToast");
const toast = { show: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() };

const link = (name: string, extra: Partial<Link> = {}): Link => ({
  subjectId: `id-${name}`,
  name,
  kind: "aircraft",
  state: "suggested",
  source: "keyword",
  confidence: null,
  ...extra,
});
const TAGS = [
  "Shot|Landing",
  "Event|Silverstone Trackday 2026",
  "Registration|G-EUPT",
  "Operator|Harbour Air",
  "plain",
];

describe("vehicle chip order", () => {
  it("follows each kind's order, then any other detail A to Z, and skips plain tags", () => {
    const order = (kind: Parameters<typeof detailChips>[1]) =>
      detailChips([...TAGS, "Zeta|1", "Alpha|2"], kind, false).map((f) => f.facet);
    expect(order("aircraft")).toEqual(["Operator", "Registration", "Event", "Shot", "Alpha", "Zeta"]);
    expect(order("car")).toEqual(["Registration", "Event", "Shot", "Alpha", "Operator", "Zeta"]);
    expect(order("train")).toEqual(["Operator", "Event", "Shot", "Alpha", "Registration", "Zeta"]);
  });

  it("reads the older keys as today's and leaves Make and Model to the vehicle chip", () => {
    const tags = ["Car number|46", "Driver|Sam Lee", "Make|Porsche", "Model|Porsche 911"];
    expect(detailChips(tags, "car", true).map((f) => [f.facet, f.value])).toEqual([
      ["Car", "46"],
      ["Player", "Sam Lee"],
    ]);
    expect(detailChips(tags, "car", false).map((f) => f.facet)).toContain("Make");
  });
});

describe("Accept all", () => {
  it("takes the first sure suggestion and leaves a confirmed chip and a picture guess as they are", () => {
    const confirmed = link("Airbus", { state: "confirmed" });
    const keyword = link("Airbus A320neo");
    const guess = link("Boeing 737", { source: "picture", confidence: 0.35 });
    const sureGuess = link("Boeing 787", { source: "picture", confidence: 0.9 });
    expect(acceptable([confirmed, keyword, guess, sureGuess])).toEqual([keyword]);
    expect(acceptable([confirmed, guess, sureGuess])).toEqual([sureGuess]);
  });
});

describe("VehicleChips", () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset().mockResolvedValue({ updated: 1 });
    toast.show.mockReset();
  });

  function show(subjects: Link[], tags: string[] = []) {
    get.mockResolvedValue({ total: 1, items: [{ captureId: "c1", tags, subjects, event: null }] });
    const keys = createRef<{ acceptAll: () => void; identify: () => void }>();
    render(
      <ToastContext.Provider value={toast}>
        <VehicleChips captureId="c1" keys={keys} />
      </ToastContext.Provider>,
    );
    return keys;
  }

  it("asks about a low-confidence guess and wraps a very long name", async () => {
    const long = "B".repeat(200);
    show([link("Boeing 737", { source: "picture", confidence: 0.35 }), link(long, { state: "confirmed" })]);
    expect(await screen.findByText("Boeing 737?")).toBeTruthy();
    const name = screen.getByText(long);
    expect(name.className).toContain("wrap-anywhere");
    expect(name.className).not.toContain("truncate");
  });

  it("confirms the sure suggestion with the accept key and offers Undo that restores the vehicle it replaced", async () => {
    post.mockResolvedValueOnce({
      updated: 1,
      confirmed: ["c1"],
      replaced: [{ subjectId: "id-Old", captureIds: ["c1"] }],
    });
    const keys = show([link("Airbus A320neo"), link("Boeing 737", { source: "picture", confidence: 0.35 })]);
    await screen.findByText("Airbus A320neo");
    await act(async () => keys.current!.acceptAll());
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/vehicles/photos/subject", {
      captureIds: ["c1"],
      subjectId: "id-Airbus A320neo",
      action: "confirm",
    });
    const [message, options] = toast.show.mock.calls[0];
    expect(message).toBe("Confirmed Airbus A320neo");
    await act(async () => options.actions[0].onClick());
    expect(post.mock.calls.slice(1).map(([, body]) => body)).toEqual([
      { captureIds: ["c1"], subjectId: "id-Airbus A320neo", action: "reset" },
      { captureIds: ["c1"], subjectId: "id-Old", action: "restore" },
    ]);
  });

  it("folds a row of hundreds of details", async () => {
    show(
      [],
      Array.from({ length: 300 }, (_, i) => `Car|${i}`),
    );
    expect(await screen.findAllByText("Car number")).toHaveLength(12);
    fireEvent.click(screen.getByRole("button", { name: "288 more" }));
    expect(screen.getAllByText("Car number")).toHaveLength(300);
  });
});
