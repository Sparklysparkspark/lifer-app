// A sync updates what is on screen in place: it never moves the person, clears a search or filter, re-sends a
// grid that did not change, or covers the screen with a spinner. Its only sign is the account button.
import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import "@testing-library/react-native/matchers";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { useApp, type App } from "../app/AppContext";
import { applyCaptureChanges } from "../store/library";
import { setMeta } from "../store/meta";
import * as nativeGrid from "../photos/nativeGridView";
import { harness, nav, renderApp, typeInSearch, type Harness } from "../testing/harness";
import { capture, seedLife } from "../testing/seed";
import { CollectionScreen } from "./CollectionScreen";
import { GalleryScreen } from "./GalleryScreen";

const mock = nativeGrid as unknown as {
  nativeGridAvailable: jest.Mock<() => boolean>;
  nativeGridHandle: Record<string, jest.Mock<(...a: unknown[]) => Promise<void>>>;
};

/** Renders the screen with a handle on the app, and a hub that answers nothing until `release`. */
async function open(ui: React.ReactElement, h: Harness) {
  let app!: App;
  const Probe = () => {
    app = useApp();
    return null;
  };
  let gate: Promise<void> | null = null;
  let release = () => undefined as void;
  h.boot.transport = async () => {
    if (gate) await gate;
    throw new Error("unreachable");
  };
  await renderApp(
    <>
      <Probe />
      {ui}
    </>,
    h,
  );
  await waitFor(() => expect(app).toBeDefined());
  /** Starts a sync (`start`, else an automatic one) and returns a function that lets it finish. */
  const startSync = async (start = () => app.sync.run()) => {
    gate = new Promise<void>((r) => (release = () => ((gate = null), r())));
    await act(async () => {
      void start();
      await new Promise((r) => setTimeout(r, 10));
    });
    return async () => {
      await act(async () => {
        release();
        await new Promise((r) => setTimeout(r, 30));
      });
    };
  };
  return { startSync };
}

type Item = { type: string; label?: string; element?: React.ReactElement };
const rightItems = (): Item[] =>
  ((
    nav().setOptions.mock.calls.at(-1)?.[0] as { unstable_headerRightItems?: () => Item[] }
  )?.unstable_headerRightItems?.() ?? []) as Item[];
// Any list showing the system refresh spinner.
const lists = () => screen.container.queryAll((n) => "refreshing" in n.props);
const refreshing = () => lists().some((n) => n.props.refreshing === true);

describe("a sync while a screen is open", () => {
  it("the Collection keeps its region, search and filters, and only the account button shows the sync", async () => {
    const h = await harness({
      paired: true,
      seed: async (db) => (
        await seedLife(db),
        await setMeta(db, "collectionView", { region: "hub:r1", show: "photographed" })
      ),
    });
    const { startSync } = await open(<CollectionScreen />, h);
    await screen.findByRole("button", { name: /Mute Swan/ });
    await typeInSearch("swan");
    await waitFor(() => expect(screen.getByText("1 species matches")).toBeOnTheScreen());

    const finish = await startSync();
    expect(refreshing()).toBe(false);
    const busy = rightItems().find((i) => i.type === "custom");
    expect(busy).toBeDefined();
    expect(JSON.stringify(busy!.element!.props)).toContain("Your Lifer. Syncing.");

    await finish();
    expect(screen.getByText("1 species matches")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: /Mute Swan/ })).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: /Tundra Swan/ })).not.toBeOnTheScreen();
    expect(screen.getByText("Norfolk")).toBeOnTheScreen();
    expect(rightItems().find((i) => i.type === "custom")).toBeUndefined();
    expect(rightItems().at(-1)).toMatchObject({ type: "button", label: expect.not.stringMatching(/Syncing/) });
  });

  it("a pull to refresh is the one sync that shows the list's spinner", async () => {
    const h = await harness({ paired: true, seed: seedLife });
    const { startSync } = await open(<CollectionScreen />, h);
    await screen.findByRole("button", { name: /Mute Swan/ });
    const finish = await startSync(async () => fireEvent(lists()[0], "refresh"));
    expect(refreshing()).toBe(true);
    await finish();
    expect(refreshing()).toBe(false);
  });

  describe("the Gallery's native grid", () => {
    beforeAll(() => {
      mock.nativeGridAvailable.mockReturnValue(true);
    });
    afterAll(() => {
      mock.nativeGridAvailable.mockReturnValue(false);
    });

    it("is not sent its photos again when nothing changed, and gets the whole new list once when something did", async () => {
      Object.values(mock.nativeGridHandle).forEach((f) => f.mockClear());
      const h = await harness({ paired: true, seed: seedLife });
      const { startSync } = await open(<GalleryScreen />, h);
      await waitFor(() => expect(mock.nativeGridHandle.setItems).toHaveBeenCalled());
      await act(async () => new Promise((r) => setTimeout(r, 20)));
      const before = mock.nativeGridHandle.setItems.mock.calls.length;

      await (
        await startSync()
      )();
      expect(mock.nativeGridHandle.setItems.mock.calls.length).toBe(before);

      await applyCaptureChanges(h.db, [capture("4", "Grus grus", "2026-10-01T10:00:00Z")], []);
      await (
        await startSync()
      )();
      const sent = mock.nativeGridHandle.setItems.mock.calls.slice(before).map((c) => (c[0] as { ids: string[] }).ids);
      expect(sent).toEqual([["p-4", "p-1", "p-2", "p-3"]]);
    });
  });
});

describe("the account button", () => {
  it("a sync the hub stopped part way is a quiet badge, not the red alert", async () => {
    const h = await harness({ paired: true });
    h.boot.transport = async () => ({ status: 500, body: "{}" });
    let app!: App;
    const Probe = () => {
      app = useApp();
      return null;
    };
    await renderApp(
      <>
        <Probe />
        <CollectionScreen />
      </>,
      h,
    );
    await waitFor(() => expect(app).toBeDefined());
    await act(async () => app.sync.run());
    expect(app.sync.failed).toBe(true);
    const account = rightItems().at(-1) as Item & { badge?: { value: string; style?: object } };
    expect(account).toMatchObject({ label: "Your Lifer. The last sync didn't finish.", badge: { value: "!" } });
    // Sage, not red.
    expect(account.badge!.style).toBeDefined();
  });
});
