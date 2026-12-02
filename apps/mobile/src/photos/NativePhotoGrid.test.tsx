import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import "@testing-library/react-native/matchers";
import { act, screen, waitFor } from "@testing-library/react-native";
import { MediaService } from "../media/service";
import { GalleryScreen } from "../screens/GalleryScreen";
import { getMeta } from "../store/meta";
import { harness, nav, renderApp } from "../testing/harness";
import { seedLife } from "../testing/seed";
import * as nativeGrid from "./nativeGridView";
import { zoomOriginFor } from "./zoomOrigin";

const mock = nativeGrid as unknown as {
  nativeGridAvailable: jest.Mock<() => boolean>;
  nativeGridHandle: Record<string, jest.Mock<(...a: unknown[]) => Promise<void>>>;
};
type Props = Record<string, (e: { nativeEvent: object }) => void> & { columns: number; headerHeight: number };
const grid = () => screen.getByTestId("native-photo-grid").props as Props;
const fire = (name: string, nativeEvent: object) => act(async () => grid()[name]({ nativeEvent }));

describe("the native photo grid", () => {
  beforeAll(() => {
    mock.nativeGridAvailable.mockReturnValue(true);
  });
  afterAll(() => {
    mock.nativeGridAvailable.mockReturnValue(false);
  });

  it("gets the photos and the grid on screen first, then the other column counts", async () => {
    Object.values(mock.nativeGridHandle).forEach((f) => f.mockClear());
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<GalleryScreen />, h);
    await waitFor(() => expect(mock.nativeGridHandle.setLayout.mock.calls.length).toBeGreaterThan(3));
    const items = mock.nativeGridHandle.setItems.mock.calls.at(-1)![0] as { ids: string[]; titles: string[] };
    expect(items.ids).toEqual(["p-1", "p-2", "p-3"]);
    expect(items.titles).toEqual(["September 2026", "August 2026", "July 2026"]);
    const keys = mock.nativeGridHandle.setLayout.mock.calls.map((c) => (c[0] as { key: number }).key);
    expect(keys[0]).toBe(grid().columns);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("a tap opens the viewer, which grows from that tile and hides it natively", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<GalleryScreen />, h);
    await screen.findByTestId("native-photo-grid");
    await fire("onLayout", { layout: { x: 0, y: 0, width: 390, height: 800 } });
    await fire("onTap", { index: 1 });
    expect(nav().navigate).toHaveBeenCalledWith("Viewer", { ids: ["p-1", "p-2", "p-3"], index: 1 });
    const origin = zoomOriginFor("p-2")!;
    expect(origin.frameOf("p-2")!.width).toBeGreaterThan(0);
    origin.hide("p-2");
    expect(mock.nativeGridHandle.setHidden).toHaveBeenLastCalledWith(1);
    origin.hide(null);
    expect(mock.nativeGridHandle.setHidden).toHaveBeenLastCalledWith(-1);
  });

  it("a pinch's new column count is saved", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<GalleryScreen />, h);
    await screen.findByTestId("native-photo-grid");
    await fire("onColumns", { columns: 5 });
    await waitFor(async () => expect((await getMeta<{ columns: number }>(h.db, "galleryView"))?.columns).toBe(5));
    expect(grid().columns).toBe(5);
  });

  it("scrolled, the line under the title names the month at the top of the view, and only that", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<GalleryScreen />, h);
    await screen.findByTestId("native-photo-grid");
    expect(screen.getByText("3 photos")).toBeOnTheScreen();
    await fire("onGridScroll", { y: 300, max: 900, viewport: 800 });
    await fire("onVisible", { first: 1, last: 2 });
    expect(screen.getByText("August 2026")).toBeOnTheScreen();
    expect(screen.queryByText("3 photos")).toBeNull();
    await fire("onGridScroll", { y: 0, max: 900, viewport: 800 });
    expect(screen.getByText("3 photos")).toBeOnTheScreen();
  });

  it("fetches thumbnails the phone has not saved and tells the grid when they land", async () => {
    let arrive: ((path: string) => void) | undefined;
    const thumb = jest.spyOn(MediaService.prototype, "thumb").mockImplementation(() => null);
    const watch = jest.spyOn(MediaService.prototype, "watch").mockImplementation((_id, fn) => {
      arrive = fn as (path: string) => void;
      return () => undefined;
    });
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<GalleryScreen />, h);
    await screen.findByTestId("native-photo-grid");
    await fire("onThumbs", { need: [2], drop: [] });
    expect(watch).toHaveBeenCalledWith("p-3", expect.any(Function));
    await act(async () => {
      arrive!("/c/p-3.img");
      await new Promise((r) => setTimeout(r, 150));
    });
    expect(mock.nativeGridHandle.thumbsReady).toHaveBeenLastCalledWith([2]);
    thumb.mockRestore();
    watch.mockRestore();
  });
});
