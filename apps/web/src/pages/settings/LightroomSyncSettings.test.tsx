// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const put = vi.fn();
const post = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: {
    get: (p: string) => get(p),
    put: (p: string, b: unknown) => put(p, b),
    post: (p: string, b: unknown) => post(p, b),
  },
}));
vi.mock("../../hooks/useDeploymentMode", () => ({ useDeploymentMode: () => "desktop" }));
let modes = ["wildlife"];
vi.mock("../../hooks/useModes", () => ({ useModes: () => modes }));

const { default: LightroomSyncSettings } = await import("./LightroomSyncSettings");
const { ToastContext } = await import("../../hooks/useToast");
const { ConfirmContext } = await import("../../hooks/useConfirm");

const FILE = "/Volumes/Archive A/Family Trips.lrcat";
const ROOTS = { species: "Species", event: "Events", team: "Teams", player: "Players", place: "Places" };
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
const confirm = vi.fn();
type Summary = import("../../api/client").ApiResponse<"/lightroom/sync/summary">;
const EMPTY: Summary = { error: null, paused: null, toLightroom: null, batches: [] };

function serve({
  keepInStep = false,
  summary = EMPTY,
  preview = { firstSync: true, photos: 12, keywords: 30 },
  keywords = [] as { uuid: string; path: string }[],
  albums = [] as { id: string; name: string; captureCount: number }[],
} = {}) {
  get.mockImplementation((p: string) =>
    Promise.resolve(
      p === "/lightroom/sync"
        ? {
            catalogs: [
              {
                catalogUuid: "CAT-1",
                path: FILE,
                roots: ROOTS,
                ignored: [],
                keepInStep,
                readThrough: null,
                paused: false,
                albums: [],
                albumSet: null,
              },
            ],
            running: false,
          }
        : p.startsWith("/lightroom/sync/summary")
          ? summary
          : p.startsWith("/lightroom/sync/preview")
            ? preview
            : p.startsWith("/lightroom/sync/keywords")
              ? { keywords }
              : p.startsWith("/albums")
                ? { albums }
                : { path: FILE },
    ),
  );
}

const show = () =>
  render(
    <ConfirmContext.Provider value={confirm}>
      <ToastContext.Provider value={toast}>
        <LightroomSyncSettings path={FILE} />
      </ToastContext.Provider>
    </ConfirmContext.Provider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  modes = ["wildlife"];
  put.mockResolvedValue({ ok: true });
  post.mockResolvedValue({ ok: true });
});

describe("LightroomSyncSettings", () => {
  it("shows the first write into Lightroom and writes nothing until agreed", async () => {
    serve();
    show();
    const toggle = await screen.findByRole("switch", { name: "Keep in step with Lightroom" });
    confirm.mockResolvedValueOnce(false);
    fireEvent.click(toggle);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(confirm.mock.calls[0][0].message).toBe(
      "Lifer will add up to 30 keywords to 12 photos in Lightroom, the next time Lightroom is open.",
    );
    expect(put).not.toHaveBeenCalled();

    confirm.mockResolvedValueOnce(true);
    fireEvent.click(toggle);
    await vi.waitFor(() =>
      expect(put).toHaveBeenCalledWith("/lightroom/sync", { catalogUuid: "CAT-1", keepInStep: true }),
    );
  });

  it("turns on without asking once Lightroom has been written to", async () => {
    serve({ preview: { firstSync: false, photos: 12, keywords: 30 } });
    show();
    fireEvent.click(await screen.findByRole("switch", { name: "Keep in step with Lightroom" }));
    await vi.waitFor(() => expect(put).toHaveBeenCalled());
    expect(confirm).not.toHaveBeenCalled();
  });

  it("offers only the roots of modes that are on", async () => {
    serve();
    show();
    fireEvent.click((await screen.findAllByRole("button", { name: "Edit" }))[0]);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Species")).toBeTruthy();
    expect(within(dialog).getByText("Places")).toBeTruthy();
    expect(within(dialog).queryByText("Events")).toBeNull();
    expect(within(dialog).queryByText("Players")).toBeNull();
  });

  it("with General on, offers events but not teams or players", async () => {
    modes = ["wildlife", "general"];
    serve();
    show();
    fireEvent.click((await screen.findAllByRole("button", { name: "Edit" }))[0]);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Events")).toBeTruthy();
    expect(within(dialog).queryByText("Teams")).toBeNull();
  });

  it("holds 5,000 long keywords: shows a slice, searches, saves the ignore list with Undo", async () => {
    const long = "Family Trips ".repeat(15).trim();
    const keywords = Array.from({ length: 5000 }, (_, i) => ({ uuid: `KW-${i}`, path: `${long} ${i}` }));
    serve({ keywords });
    show();
    fireEvent.click((await screen.findAllByRole("button", { name: "Edit" }))[0]);
    await screen.findByText("Showing 200 of 5,000. Search to find the rest.");
    expect(screen.getAllByRole("checkbox")).toHaveLength(200);
    fireEvent.change(screen.getByRole("textbox", { name: "Search keywords, e.g. Family" }), {
      target: { value: " 4321" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: `${long} 4321` }));
    expect(screen.getByText("1 keyword stays in Lightroom only.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() =>
      expect(put).toHaveBeenCalledWith("/lightroom/sync", { catalogUuid: "CAT-1", roots: ROOTS, ignored: ["KW-4321"] }),
    );
    await vi.waitFor(() => expect(toast.show).toHaveBeenCalled());
    toast.show.mock.calls[0][1].actions[0].onClick();
    await vi.waitFor(() =>
      expect(put).toHaveBeenLastCalledWith("/lightroom/sync", { catalogUuid: "CAT-1", roots: ROOTS, ignored: [] }),
    );
  });

  it("keeps picked albums as collections in a named set, with Undo", async () => {
    const long = "Summer at the Harbour ".repeat(10).trim();
    const albums = Array.from({ length: 300 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      name: `${long} ${i}`,
      captureCount: i,
    }));
    serve({ albums });
    show();
    expect(await screen.findByText("Pick albums to keep as collections in Lightroom.")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[1]);
    await screen.findByText("Showing 200 of 300. Search to find the rest.");
    fireEvent.change(screen.getByRole("textbox", { name: "Search albums" }), { target: { value: " 299" } });
    fireEvent.click(screen.getByRole("checkbox", { name: `${long} 299 299 photos` }));
    fireEvent.change(screen.getByRole("textbox", { name: "Collection set" }), {
      target: { value: " From the Archive " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() =>
      expect(put).toHaveBeenCalledWith("/lightroom/sync", {
        catalogUuid: "CAT-1",
        albums: [albums[299].id],
        albumSet: "From the Archive",
      }),
    );
    await vi.waitFor(() => expect(toast.show).toHaveBeenCalled());
    toast.show.mock.calls[0][1].actions[0].onClick();
    await vi.waitFor(() =>
      expect(put).toHaveBeenLastCalledWith("/lightroom/sync", { catalogUuid: "CAT-1", albums: [], albumSet: null }),
    );
  });

  it("won't save a root left blank", async () => {
    serve();
    show();
    fireEvent.click((await screen.findAllByRole("button", { name: "Edit" }))[0]);
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getAllByRole("combobox")[0], { target: { value: "  " } });
    expect((within(dialog).getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("lists a paused read to apply or skip and each batch with Undo", async () => {
    serve({
      keepInStep: true,
      summary: {
        error: null,
        paused: {
          at: "2026-12-01T10:00:00Z",
          photos: 600,
          adds: 0,
          removals: 900,
          merges: [{ from: "Fair", into: "Harbour Fair" }],
        },
        toLightroom: null,
        batches: [
          {
            batch: "bbbbbbbb-0000-4000-8000-000000000001",
            at: "2026-12-01T09:00:00Z",
            photos: 3,
            tagsAdded: 2,
            tagsRemoved: 0,
            species: 0,
            events: 1,
            newEvents: [{ id: "eeeeeeee-0000-4000-8000-000000000001", name: "Harbour Fair" }],
            twoEvents: [],
          },
        ],
      },
    });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Review waiting changes" }));
    await screen.findByText("Recent changes");
    const panel = document.body;
    expect(within(panel).getByText("Lightroom would take 900 keywords off 600 photos in Lifer.")).toBeTruthy();
    expect(within(panel).getByText("Merge Fair into Harbour Fair")).toBeTruthy();
    expect(within(panel).getByText("New event: Harbour Fair")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Skip" }));
    await vi.waitFor(() =>
      expect(post).toHaveBeenCalledWith("/lightroom/sync/paused", {
        catalogUuid: "CAT-1",
        apply: false,
        toLightroom: false,
      }),
    );
    // Waits while the skip is applied, then the batch can be undone.
    const undo = within(panel).getByRole("button", { name: "Undo" }) as HTMLButtonElement;
    await vi.waitFor(() => expect(undo.disabled).toBe(false));
    fireEvent.click(undo);
    await vi.waitFor(() =>
      expect(post).toHaveBeenCalledWith("/lightroom/sync/undo", { batch: "bbbbbbbb-0000-4000-8000-000000000001" }),
    );
  });

  it("shows nothing for a catalogue not read yet", async () => {
    get.mockResolvedValue({ catalogs: [], running: false });
    const { container } = show();
    await vi.waitFor(() => expect(get).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});
