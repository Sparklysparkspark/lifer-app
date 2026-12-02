import { describe, expect, it, jest } from "@jest/globals";
import { Dimensions } from "react-native";
import { usePinchGesture } from "react-native-gesture-handler";
import "@testing-library/react-native/matchers";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { zoomOriginFor } from "../photos/zoomOrigin";
import { applyVectorPage } from "../search/vectorStore";
import { encodeVectorForTest } from "../search/vectorTestUtil";
import { applyCaptureChanges } from "../store/library";
import { getMeta, setMeta } from "../store/meta";
import { harness, nav, renderApp } from "../testing/harness";
import { capture, seedLife } from "../testing/seed";
import { GalleryScreen } from "./GalleryScreen";

/** An entry of the View menu (the native menu, flattened by the jest stand-in). */
const viewMenu = (name: string) => ({ press: () => fireEvent.press(screen.getByRole("menuitem", { name })) });

/** Opens the search field from the round Search button the first time, then types into it. */
async function typeInSearch(text: string) {
  const open = screen.queryByRole("button", { name: "Search" });
  if (open) await fireEvent.press(open);
  await fireEvent.changeText(screen.getByLabelText("Search"), text);
}

describe("GalleryScreen", () => {
  it("not connected: says where photos come from and offers to connect", async () => {
    const h = await harness({ mode: "standalone" });
    await renderApp(<GalleryScreen />, h);
    expect(await screen.findByText(/appear here once you connect/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Connect to your computer or server" }));
    expect(nav().navigate).toHaveBeenCalledWith("Connect");
  });

  it("paired with nothing yet: points at pull to refresh", async () => {
    const h = await harness({ paired: true });
    await renderApp(<GalleryScreen />, h);
    expect(await screen.findByText(/Pull down to sync/)).toBeOnTheScreen();
  });

  it("shows the library by month with headings and the count, and opens the viewer on the tapped photo", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<GalleryScreen />, h);
    expect(await screen.findByText(/September 2026/)).toBeOnTheScreen();
    expect(screen.getByText(/August 2026/)).toBeOnTheScreen();
    expect(screen.getByText("3 photos")).toBeOnTheScreen();
    const tiles = await screen.findAllByRole("imagebutton");
    expect(tiles).toHaveLength(3);
    expect(screen.getByLabelText("Mute Swan, 2 September 2026")).toBeOnTheScreen();
    await fireEvent.press(tiles[1]);
    expect(nav().navigate).toHaveBeenCalledWith("Viewer", { ids: ["p-1", "p-2", "p-3"], index: 1 });
  });

  it("the tapped tile is where the viewer grows from: the grid gives its frame and empties that tile", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<GalleryScreen />, h);
    const tiles = await screen.findAllByRole("imagebutton");
    // The grid's list: the tile's nearest ancestor holding the rows.
    let list = tiles[1].parent;
    while (list && !(list.props.data && list.props.onLayout)) list = list.parent;
    await fireEvent(list!, "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 800 } },
    });
    await fireEvent.press(tiles[1]);
    const origin = zoomOriginFor("p-2");
    expect(origin).not.toBeNull();
    expect(zoomOriginFor("p-1")).toBeNull();
    const frame = origin!.frameOf("p-2");
    expect(frame).toMatchObject({ width: expect.any(Number), aspect: expect.any(Number) });
    expect(frame!.width).toBeGreaterThan(0);
    const emptied = () => JSON.stringify(screen.getAllByRole("imagebutton")[1].children).includes('"opacity":0');
    expect(emptied()).toBe(false);
    await act(async () => origin!.hide("p-2"));
    expect(emptied()).toBe(true);
    await act(async () => origin!.hide(null));
    expect(emptied()).toBe(false);
  });

  it("Continuous layout drops the month headings and keeps every photo; the View menu also offers 16 across", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<GalleryScreen />, h);
    expect(await screen.findByText(/September 2026/)).toBeOnTheScreen();
    await viewMenu("Continuous").press();
    await waitFor(() => expect(screen.queryByText(/September 2026/)).not.toBeOnTheScreen());
    expect(screen.getAllByRole("imagebutton")).toHaveLength(3);
    await viewMenu("By date").press();
    expect(await screen.findByText(/September 2026/)).toBeOnTheScreen();
  });

  it("at 16 across (set by pinching) the grid is continuous whatever the layout; the View menu has no grid sizes", async () => {
    const h = await harness({
      mode: "standalone",
      seed: async (db) => (await seedLife(db), await setMeta(db, "galleryView", { columns: 16, layout: "date" })),
    });
    await renderApp(<GalleryScreen />, h);
    await waitFor(() => expect(screen.getAllByRole("imagebutton")).toHaveLength(3));
    expect(screen.queryByText(/September 2026/)).not.toBeOnTheScreen();
    expect(screen.getByRole("menuitem", { name: "By date" })).toBeOnTheScreen();
    expect(screen.getByRole("menuitem", { name: "Aspect ratio grid" })).toBeOnTheScreen();
    expect(screen.queryByRole("menuitem", { name: "16 across" })).not.toBeOnTheScreen();
    expect(screen.queryByRole("menuitem", { name: "1 across" })).not.toBeOnTheScreen();
  });

  it("searches offline by species name from the plural, and by place", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<GalleryScreen />, h);
    await screen.findAllByRole("imagebutton");
    await typeInSearch("swans");
    await waitFor(() => expect(screen.getAllByRole("imagebutton")).toHaveLength(2));
    expect(screen.queryByText(/September 2026/)).not.toBeOnTheScreen();
    await typeInSearch("slimbridge");
    await waitFor(() => expect(screen.getAllByRole("imagebutton")).toHaveLength(1));
    await typeInSearch("dragons");
    expect(await screen.findByText("No photos match dragons.")).toBeOnTheScreen();
  });

  it("with smart search ready, answers on the phone without asking the hub", async () => {
    const embed = async (texts: string[]) =>
      texts.map(() => Float32Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
    const h = await harness({
      paired: true,
      embed,
      replies: { "/sync/changes": { items: [], purged: [], last: null, next: null } },
      seed: async (db) => {
        await seedLife(db);
        await setMeta(db, "smart.model", { version: "v1", files: { encoder: "x" }, complete: true });
        await setMeta(db, "smart.vectors", { imageModelVersion: "i1", cursor: null, complete: true });
        await applyVectorPage(db, {
          imageModelVersion: "i1",
          dimension: 768,
          removed: [],
          last: null,
          next: null,
          items: ["1", "2", "3"].map((id) => ({ id, updatedAt: "x", vector: encodeVectorForTest([0, 1]) })),
        });
      },
    });
    await renderApp(<GalleryScreen />, h);
    await screen.findAllByRole("imagebutton");
    await typeInSearch("swans");
    await waitFor(() => expect(screen.getAllByRole("imagebutton")).toHaveLength(2));
    expect(await screen.findByText("2 photos match")).toBeOnTheScreen();
    expect(h.calls.some((c) => c.includes("/gallery/search"))).toBe(false);
  });

  it("shows what a multi-part search was read as, as tokens that take their words out when removed", async () => {
    const embed = async (texts: string[]) =>
      texts.map(() => Float32Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
    const h = await harness({
      paired: true,
      embed,
      replies: { "/sync/changes": { items: [], purged: [], last: null, next: null } },
      seed: async (db) => {
        await seedLife(db);
        await setMeta(db, "smart.model", { version: "v1", files: { encoder: "x" }, complete: true });
        await setMeta(db, "smart.vectors", { imageModelVersion: "i1", cursor: null, complete: true });
      },
    });
    await renderApp(<GalleryScreen />, h);
    await screen.findAllByRole("imagebutton");
    await typeInSearch("swans in 2026");
    const remove = await screen.findByRole("button", { name: /^Remove filter: .*2026/ });
    expect(screen.getByRole("button", { name: /^Remove filter: .*swan/i })).toBeOnTheScreen();
    await fireEvent.press(remove);
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Remove filter: .*2026/ })).not.toBeOnTheScreen());
    // One part left is no longer a list of tokens.
    expect(screen.queryByRole("button", { name: /^Remove filter:/ })).not.toBeOnTheScreen();
  });

  it("while smart search is still downloading and the hub is out of reach, says so under the saved matches", async () => {
    const h = await harness({ paired: true, seed: seedLife });
    await renderApp(<GalleryScreen />, h);
    await screen.findAllByRole("imagebutton");
    await act(async () => {
      (h.boot.smart as unknown as { set(p: object): void }).set({ phase: "downloading", done: 1, total: 4 });
    });
    await typeInSearch("swans");
    expect(await screen.findByText(/Smart search is still getting ready/)).toBeOnTheScreen();
  });

  it("a year filter narrows, counts on the Filters button, and the View menu changes the rows", async () => {
    const h = await harness({
      mode: "standalone",
      seed: async (db) => (await seedLife(db), await setMeta(db, "galleryView", { year: "2026" })),
    });
    await renderApp(<GalleryScreen />, h);
    expect(await screen.findByText("3 photos match")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Filters, 1 on" }));
    expect(nav().navigate).toHaveBeenCalledWith("Filters", { scope: "gallery" });
    await viewMenu("Aspect ratio grid").press();
    await waitFor(() => expect(screen.getAllByRole("imagebutton")).toHaveLength(3));
  });

  it("with the hub reachable, its search adds photos the phone did not find", async () => {
    const h = await harness({
      paired: true,
      seed: async (db) => applyCaptureChanges(db, [capture("1", "Cygnus olor")], []),
      replies: { "/gallery/search": { items: [{ photoId: "p-remote", takenAt: null }] } },
    });
    await renderApp(<GalleryScreen />, h);
    await screen.findAllByRole("imagebutton");
    await typeInSearch("sunset");
    await waitFor(() => expect(h.calls.some((c) => c.startsWith("GET /gallery/search?q=sunset"))).toBe(true));
    await waitFor(() => expect(screen.getAllByRole("imagebutton")).toHaveLength(1));
  });

  it("handles a big library without drawing it all", async () => {
    const h = await harness({
      mode: "standalone",
      seed: async (db) => {
        await db.tx(async () => {
          for (let i = 0; i < 20000; i++)
            await db.run(
              "INSERT INTO captures (id, photo_id, scientific_name, taken_at) VALUES (?, ?, 'Cygnus olor', ?)",
              [`c${i}`, `p${i}`, `2025-${String(1 + (i % 12)).padStart(2, "0")}-15T00:00:00Z`],
            );
        });
      },
    });
    await renderApp(<GalleryScreen />, h);
    const tiles = await screen.findAllByRole("imagebutton");
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.length).toBeLessThan(500);
  });

  describe("pinch", () => {
    type Pinch = {
      onBegin: () => void;
      onActivate: (e: { focalX: number; focalY: number }) => void;
      onDeactivate: (e: { scale: number; canceled: boolean }) => void;
      onFinalize: () => void;
    };
    /** Plays one pinch through the grid's gesture config, ending at `scale`. */
    const pinchTo = async (scale: number, canceled = false) => {
      const g = (usePinchGesture as unknown as jest.Mock).mock.calls.at(-1)![0] as Pinch;
      await act(async () => {
        g.onBegin();
        g.onActivate({ focalX: 50, focalY: 300 });
        g.onDeactivate({ scale, canceled });
        g.onFinalize();
      });
    };
    const columns = async (h: Awaited<ReturnType<typeof harness>>) =>
      (await getMeta<{ columns: number }>(h.db, "galleryView"))?.columns;
    const start = async (cols: number) => {
      const h = await harness({
        mode: "standalone",
        seed: async (db) => (await seedLife(db), await setMeta(db, "galleryView", { columns: cols, layout: "date" })),
      });
      await renderApp(<GalleryScreen />, h);
      await screen.findAllByRole("imagebutton");
      return h;
    };

    it("changes the grid only when let go, one step however far the fingers went", async () => {
      const h = await start(5);
      await pinchTo(6);
      await waitFor(async () => expect(await columns(h)).toBe(3));
    });

    it("a small or cancelled pinch leaves the grid as it was", async () => {
      const h = await start(5);
      await pinchTo(1.3);
      await pinchTo(0.4, true);
      expect(await columns(h)).toBe(5);
    });

    it("search results are 3 across whatever the library is pinched to, and pinch on their own", async () => {
      const h = await start(12);
      const tileWidth = () => {
        const tile = screen.getAllByRole("imagebutton")[0];
        return (tile.children[0] as unknown as { props: { style: { width: number } } }).props.style.width;
      };
      const { width } = Dimensions.get("window");
      await typeInSearch("swans");
      await waitFor(() => expect(screen.getAllByRole("imagebutton")).toHaveLength(2));
      expect(tileWidth()).toBe(Math.floor(width / 3));
      await pinchTo(1.5);
      await waitFor(() => expect(tileWidth()).toBeGreaterThan(Math.floor(width / 3)));
      expect(await columns(h)).toBe(12);
    });

    it("pinching in adds a step; a finger lifting off the pinch does not open a photo", async () => {
      const h = await start(5);
      (nav().navigate as jest.Mock).mockClear();
      await pinchTo(0.5);
      await fireEvent.press(screen.getAllByRole("imagebutton")[0]);
      expect(nav().navigate).not.toHaveBeenCalledWith("Viewer", expect.anything());
      await waitFor(async () => expect(await columns(h)).toBe(7));
    });
  });

  it("month headings scroll with their rows: none sticks, the title names the month instead", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<GalleryScreen />, h);
    const tiles = await screen.findAllByRole("imagebutton");
    let list = tiles[0].parent;
    while (list && !(list.props.data && list.props.onLayout)) list = list.parent;
    expect(list!.props.stickyHeaderIndices ?? []).toEqual([]);
    expect(list!.props.stickyHeaderConfig).toBeUndefined();
  });
});
