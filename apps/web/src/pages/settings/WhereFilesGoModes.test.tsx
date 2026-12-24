// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "../../components/ConfirmProvider";
import { DEFAULT_FILING_RULES, MODE_FILING_PRESETS, type Mode } from "@lifer/shared";

const get = vi.fn();
const put = vi.fn();
const post = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: {
    get: (...a: unknown[]) => get(...a),
    put: (...a: unknown[]) => put(...a),
    post: (...a: unknown[]) => post(...a),
  },
}));
vi.mock("../../hooks/useJobPoll", () => ({
  useJobPoll: () => ({
    status: null,
    start: vi.fn(),
    cancel: vi.fn(),
    starting: false,
    cancelling: false,
    actionError: null,
  }),
}));
vi.mock("../../hooks/useStorageVolumes", () => ({ useStorageVolumes: () => ({ volumes: [], loaded: true }) }));
let modes: Mode[] = ["wildlife", "general"];
vi.mock("../../hooks/useModes", () => ({ useModes: () => modes }));
const setLocal = vi.fn();
vi.mock("../../hooks/useSettings", () => ({
  useSettings: () => ({
    settings: { filingRules: DEFAULT_FILING_RULES, modes, modeFilingRules: {} },
    setLocal,
  }),
  refreshSettings: vi.fn(),
}));
vi.mock("../../lib/filingRules", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/filingRules")>()),
  chooseFolder: () => Promise.resolve("/Pictures/Archive"),
}));

const { default: WhereFilesGo } = await import("./WhereFilesGo");

const proposal = {
  found: true,
  sampled: false,
  foldersPerLevel: [3, 90],
  leftAlone: ["Other"],
  branches: [
    ["Family Events", "event", "{words} {year}"],
    ["Family Trips", "trip", "{words} {year}"],
    ["Miscellaneous Photos by Year", "date", "{year} Miscellaneous"],
  ].map(([category, kind, pattern]) => ({
    category,
    kind,
    ruleLevels: [],
    examples: [],
    named: [{ path: "Christmas 2012", name: "Christmas 2012", kind: kind === "trip" ? "trip" : "event", year: 2012 }],
    levels: [{ template: pattern, pattern, fit: 44, total: 45, confidence: 0.97, misfits: ["Archive"] }],
  })),
};

beforeEach(() => {
  vi.clearAllMocks();
  modes = ["wildlife", "general"];
  get.mockImplementation((path: string) => {
    if (path.startsWith("/settings/folder-layout/example")) {
      const raw = new URL(path, "http://x").searchParams.get("branches");
      if (!raw) return Promise.resolve({ path: "Library/Robin/IMG.jpg", sample: true });
      const branches = JSON.parse(raw) as { when: string }[];
      return Promise.resolve({
        path: "x",
        sample: true,
        branches: branches.map((b) => ({ when: b.when, path: `Sample/${b.when}/IMG.jpg` })),
      });
    }
    if (path.startsWith("/library/layout-match/"))
      return Promise.resolve({ id: "m1", folder: "/Pictures/Archive", running: false, error: null, proposal });
    return Promise.resolve({});
  });
  put.mockImplementation((_p: string, body: Record<string, unknown>) => Promise.resolve({ filingRules: body }));
  post.mockImplementation((path: string) =>
    Promise.resolve(
      path === "/library/layout-match"
        ? { id: "m1", folder: "/Pictures/Archive", running: false, error: null, proposal }
        : { tripsCreated: 0, tripsSkipped: 0, importQueued: false },
    ),
  );
});
afterEach(cleanup);

async function openGeneral() {
  render(
    <ConfirmProvider>
      <WhereFilesGo />
    </ConfirmProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "General" }));
}

describe("Where files go with modes", () => {
  it("shows no mode switch for a Wildlife-only account", async () => {
    modes = ["wildlife"];
    render(
      <ConfirmProvider>
        <WhereFilesGo />
      </ConfirmProvider>,
    );
    await screen.findByText("Layout");
    expect(screen.queryByRole("button", { name: "General" })).toBeNull();
  });

  it("shows General's layouts, with no mode switch, when General is the only mode", async () => {
    modes = ["general"];
    render(
      <ConfirmProvider>
        <WhereFilesGo />
      </ConfirmProvider>,
    );
    expect(await screen.findByRole("heading", { name: "By year and date" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Wildlife" })).toBeNull();
    expect(screen.queryByText("Camera RAWs")).toBeNull();
  });

  it("saves each General preset under mode general and never touches Wildlife's rules", async () => {
    await openGeneral();
    const presets = MODE_FILING_PRESETS.general!;
    const names = ["By year and date", "By date", "Events and trips"];
    for (const [i, name] of names.entries()) {
      const card = (await screen.findByRole("heading", { name })).closest("li")!;
      const use = within(card).queryByRole("button", { name: "Use this" });
      if (!use) continue; // the first preset is in use until another is picked
      fireEvent.click(use);
      await waitFor(() =>
        expect(put).toHaveBeenLastCalledWith("/settings/filing-rules", expect.objectContaining({ mode: "general" })),
      );
      expect(put.mock.lastCall![1].edit.layout).toEqual(presets[i].rules.edit.layout);
    }
    expect(put.mock.calls.every(([, body]) => body.mode === "general")).toBe(true);
  });

  it("leaves Reorganize to Library's one row, whichever mode is shown", async () => {
    await openGeneral();
    await screen.findByRole("button", { name: "Match a folder I already have" });
    expect(screen.queryByRole("button", { name: "Reorganize" })).toBeNull();
  });

  it("offers no taxon details when building a General pattern", async () => {
    await openGeneral();
    fireEvent.click(await screen.findByRole("button", { name: "Make my own" }));
    const menu = (await screen.findAllByLabelText(/Add a detail to/))[0];
    const options = within(menu)
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toContain("Trip name");
    expect(options.join(" ")).not.toMatch(/species|family|order|genus|group/i);
  });

  it("proposes three branches, updates examples when one is left alone, and confirms with both ticks off", async () => {
    await openGeneral();
    fireEvent.click(await screen.findByRole("button", { name: "Match a folder I already have" }));
    const panel = await screen.findByRole("complementary");
    expect(within(panel).getAllByRole("region")).toHaveLength(3);
    expect(within(panel).getAllByText(/44 of 45 folders fit/)).toHaveLength(3);
    await waitFor(() => expect(within(panel).getByText(/A photo on a trip/)).toBeTruthy());
    expect(within(panel).getByText(/never moves, renames or changes anything already in them/)).toBeTruthy();

    fireEvent.change(within(panel).getByLabelText("What Family Trips holds"), { target: { value: "leave" } });
    await waitFor(() => expect(within(panel).queryByText(/A photo on a trip/)).toBeNull());

    fireEvent.click(within(panel).getByRole("button", { name: "Use this layout" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/library/layout-match/m1/apply", {
        mode: "general",
        branches: [
          { category: "Family Events", kind: "event" },
          { category: "Family Trips", kind: "leave" },
          { category: "Miscellaneous Photos by Year", kind: "date" },
        ],
        makeTrips: false,
        importInPlace: false,
      }),
    );
    expect(await screen.findByRole("button", { name: "Undo layout" })).toBeTruthy();
  });
});
