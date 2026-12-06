import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import "@testing-library/react-native/matchers";
import { AccessibilityInfo, ActionSheetIOS, Dimensions, FlatList } from "react-native";
import { act, fireEvent, renderHook, screen, waitFor } from "@testing-library/react-native";
import { MediaService } from "../media/service";
import { applyCaptureChanges } from "../store/library";
import { filmstripSide, useReduceMotion } from "../photos/viewerChrome";
import { fitRect } from "../photos/zoomFrame";
import { registerZoomOrigin, zoomOpening, type ZoomTile } from "../photos/zoomOrigin";
import { harness, nav, renderApp } from "../testing/harness";
import { capture } from "../testing/seed";
import { ViewerScreen } from "./ViewerScreen";

const IDS = ["p-1", "p-2", "p-3"];
const open = async (opts: { reduceMotion?: boolean } = {}) => {
  if (opts.reduceMotion) jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
  const h = await harness({
    paired: true,
    seed: async (db) =>
      applyCaptureChanges(db, [capture("1", "Cygnus olor", "2026-09-02T10:00:00Z", { locationLabel: "X" })], []),
  });
  await renderApp(<ViewerScreen route={{ params: { ids: IDS, index: 0 } }} />, h);
  await screen.findByText("Cygnus olor");
  return h;
};
const controlsShown = () => screen.queryByRole("button", { name: "Close" }) !== null;
const photo = () => screen.getByRole("imagebutton", { name: /of 3/ });
const statusBar = () => {
  const find = (n: unknown): Record<string, unknown> | null => {
    const x = n as { type?: string; props?: Record<string, unknown>; children?: unknown[] } | string | null;
    if (!x || typeof x === "string") return null;
    if (x.type === "StatusBar") return x.props ?? {};
    for (const c of x.children ?? []) {
      const r = find(c);
      if (r) return r;
    }
    return null;
  };
  return find(screen.toJSON());
};
const swipeTo = (i: number) =>
  act(() => screen.getByTestId("viewer-pager").props.onViewableItemsChanged({ viewableItems: [{ index: i }] }));

describe("ViewerScreen immersive mode", () => {
  it("opens with the controls shown, a tap hides them, another tap brings them back", async () => {
    await open();
    expect(controlsShown()).toBe(true);
    await fireEvent.press(photo());
    expect(controlsShown()).toBe(false);
    await fireEvent.press(photo());
    expect(controlsShown()).toBe(true);
  });

  it("zooming in hides the controls and zooming out restores them", async () => {
    await open();
    const zoom = screen.getByTestId("viewer-zoom");
    await fireEvent.scroll(zoom, { nativeEvent: { zoomScale: 2 } });
    expect(controlsShown()).toBe(false);
    await fireEvent.scroll(zoom, { nativeEvent: { zoomScale: 1 } });
    expect(controlsShown()).toBe(true);
  });

  it("zooms only the photo, so pan and zoom stop at its edges and never below fit to screen", async () => {
    jest.spyOn(MediaService.prototype, "thumb").mockImplementation((id) => `file:///t/${id}.jpg`);
    await open();
    const zoom = screen.getByTestId("viewer-zoom");
    expect(zoom.props.bounces).toBe(false);
    expect(zoom.props.bouncesZoom).toBe(false);
    const findImage = (n: unknown): { props: { onLoad: (e: unknown) => void } } | null => {
      const x = n as { type?: string; props?: { onLoad: (e: unknown) => void }; children?: unknown[] } | null;
      if (!x || typeof x === "string") return null;
      if (x.type === "Image" && x.props) return { props: x.props };
      for (const c of x.children ?? []) {
        const r = findImage(c);
        if (r) return r;
      }
      return null;
    };
    const image = findImage(screen.toJSON())!;
    await act(() => image.props.onLoad({ source: { width: 3000, height: 2000 } }));
    const { width, height } = Dimensions.get("window");
    const fit = fitRect(1.5, { width, height });
    expect(screen.getByTestId("viewer-zoom").props.contentContainerStyle).toEqual({
      width: fit.width,
      height: fit.height,
    });
  });

  it("zooming in does not bring back controls the person hid before zooming", async () => {
    await open();
    await fireEvent.press(photo());
    const zoom = screen.getByTestId("viewer-zoom");
    await fireEvent.scroll(zoom, { nativeEvent: { zoomScale: 2 } });
    await fireEvent.scroll(zoom, { nativeEvent: { zoomScale: 1 } });
    expect(controlsShown()).toBe(false);
  });

  it("keeps the controls state when swiping to another photo", async () => {
    await open();
    await fireEvent.press(photo());
    await swipeTo(1);
    expect(controlsShown()).toBe(false);
    await fireEvent.press(screen.getByRole("imagebutton", { name: /2 of 3/ }));
    await swipeTo(2);
    expect(controlsShown()).toBe(true);
  });

  it("with Reduce Motion the controls go at once and the status bar does not animate", async () => {
    await open({ reduceMotion: true });
    await act(async () => undefined);
    await fireEvent.press(photo());
    expect(controlsShown()).toBe(false);
    expect(statusBar()).toMatchObject({
      hidden: true,
      animated: false,
      hideTransitionAnimation: "none",
    });
  });

  it("offers Show controls / Hide controls as a screen reader action on the photo", async () => {
    await open();
    expect(photo().props.accessibilityActions).toEqual([{ name: "toggleControls", label: "Hide controls" }]);
    await fireEvent(photo(), "accessibilityAction", { nativeEvent: { actionName: "toggleControls" } });
    expect(controlsShown()).toBe(false);
    expect(photo().props.accessibilityActions).toEqual([{ name: "toggleControls", label: "Show controls" }]);
  });

  it("closes from the button even after the controls were hidden and shown again", async () => {
    await open();
    await fireEvent.press(photo());
    await fireEvent.press(photo());
    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(nav().goBack).toHaveBeenCalled();
  });
});

describe("ViewerScreen photo menu", () => {
  it("has one More button; its menu lists View species and Info with the desktop names", async () => {
    await open();
    expect(screen.getAllByRole("button", { name: "More" })).toHaveLength(1);
    const sheet = jest.spyOn(ActionSheetIOS, "showActionSheetWithOptions").mockImplementation(() => undefined);
    await fireEvent.press(screen.getByRole("button", { name: "More" }));
    const options = sheet.mock.calls[0]![0].options;
    expect(options.slice(0, 3)).toEqual(["View species", "Compare with a species", "View full size"]);
    expect(options).toContain("Info");
  });
});

describe("ViewerScreen window changes", () => {
  it("scrolls back to the same photo when the window width changes", async () => {
    await open();
    await swipeTo(1);
    const scrollTo = jest.spyOn(FlatList.prototype, "scrollToIndex").mockImplementation(() => undefined);
    const { width, height } = Dimensions.get("window");
    await act(async () => Dimensions.set({ window: { width: width * 2, height, scale: 2, fontScale: 1 } }));
    expect(scrollTo).toHaveBeenCalledWith({ index: 1, animated: false });
  });
});

describe("filmstripSide", () => {
  it("shows up to three each side with 44 pt targets, fewer on narrow windows, none when only one fits", () => {
    expect(filmstripSide(393, 44, 4, 3)).toBe(3);
    expect(filmstripSide(320, 44, 4, 3)).toBe(2);
    expect(filmstripSide(90, 44, 4, 3)).toBe(0);
  });
});

describe("ViewerScreen zoom from a grid", () => {
  let off = () => undefined as void;
  afterEach(() => off());
  // An earlier Reduce Motion test leaves the remembered setting on.
  beforeEach(async () => {
    jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
    const hook = await renderHook(() => useReduceMotion());
    await act(async () => undefined);
    await hook.unmount();
    (nav().goBack as jest.Mock).mockClear();
  });
  const grid = (tile: ZoomTile | null = { x: 10, y: 100, width: 100, height: 100, aspect: 1.5 }, photoId = "p-1") => {
    const o = { frameOf: jest.fn((_id: string) => tile), reveal: jest.fn(), hide: jest.fn(), focus: jest.fn() };
    off = registerZoomOrigin(o);
    zoomOpening(o, photoId);
    return o;
  };
  const flying = () => screen.queryByTestId("viewer-flight") !== null;
  const landed = () => waitFor(() => expect(flying()).toBe(false), { timeout: 3000 });

  it("draws its first frame from the pictures the grid already decoded, the sharp copy at full size", async () => {
    jest.spyOn(MediaService.prototype, "thumb").mockImplementation((id) => `file:///t/${id}.jpg`);
    jest.spyOn(MediaService.prototype, "displayNow").mockImplementation((id) => `file:///p/${id}.jpg`);
    jest.spyOn(MediaService.prototype, "display").mockImplementation(async (id) => `file:///p/${id}.jpg`);
    grid();
    await open();
    type Node = { type?: string; props?: Record<string, never>; children?: unknown[] };
    const images: Node[] = [];
    const walk = (n: unknown) => {
      const x = n as Node | string | null;
      if (!x || typeof x === "string") return;
      if (x.type === "Image") images.push(x);
      x.children?.forEach(walk);
    };
    walk(screen.toJSON());
    const of = (uri: string) =>
      images.flatMap((n) => ((n.props?.source as { uri?: string } | undefined)?.uri === uri ? [n.props ?? {}] : []));
    // The page (and the flight while it lasts), each with the thumbnail and the sharp copy.
    expect(of("file:///t/p-1.jpg").length).toBeGreaterThanOrEqual(1);
    for (const n of of("file:///t/p-1.jpg")) expect(n.cachePolicy).toBe("memory-disk");
    for (const n of of("file:///p/p-1.jpg")) {
      expect(n.cachePolicy).toBe("memory-disk");
      expect(n.allowDownscaling).toBe(false);
    }
    expect(of("file:///p/p-1.jpg").length).toBeGreaterThanOrEqual(1);
    jest.restoreAllMocks();
  });

  it("grows out of the tile it hides, then hands over to the pager", async () => {
    const o = grid();
    await open();
    expect(o.frameOf).toHaveBeenCalledWith("p-1");
    expect(o.hide).toHaveBeenCalledWith("p-1");
    await landed();
  });

  it("the close button flies back into the scrolled-in tile, then shows the tile and closes", async () => {
    const o = grid();
    await open();
    await landed();
    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(o.reveal).toHaveBeenLastCalledWith("p-1");
    // The landing frame is asked for after the reveal scrolled the grid.
    expect(o.frameOf).toHaveBeenCalledTimes(2);
    expect(o.reveal.mock.invocationCallOrder.at(-1)!).toBeLessThan(o.frameOf.mock.invocationCallOrder[1]!);
    await waitFor(() => expect(nav().goBack).toHaveBeenCalled(), { timeout: 3000 });
    expect(o.hide).toHaveBeenLastCalledWith(null);
    expect(o.focus).toHaveBeenCalledWith("p-1");
  });

  it("paging keeps the grid on the photo in view, its tile hidden", async () => {
    const o = grid();
    await open();
    await swipeTo(1);
    expect(o.reveal).toHaveBeenLastCalledWith("p-2");
    expect(o.hide).toHaveBeenLastCalledWith("p-2");
  });

  it("with the tile out of view it crossfades instead of flying", async () => {
    grid(null);
    await open();
    expect(flying()).toBe(false);
    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(flying()).toBe(false);
    await waitFor(() => expect(nav().goBack).toHaveBeenCalled(), { timeout: 3000 });
  });

  it("opened from elsewhere on a photo the grid did not open, it leaves the grid alone", async () => {
    const o = grid(undefined, "p-9");
    await open();
    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(nav().goBack).toHaveBeenCalled();
    expect(o.hide).not.toHaveBeenCalled();
    expect(o.frameOf).not.toHaveBeenCalled();
  });
});

describe("ViewerScreen paging", () => {
  it("pages by the window width plus a gap", async () => {
    await open();
    const pager = screen.getByTestId("viewer-pager");
    const { width } = Dimensions.get("window");
    expect(pager.props.snapToInterval).toBe(width + 16);
    expect(pager.props.pagingEnabled).toBeFalsy();
  });
});
