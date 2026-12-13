import { describe, expect, it, jest } from "@jest/globals";
import { act, waitFor } from "@testing-library/react-native";
import { harness, renderApp } from "../testing/harness";
import { useApp, type App } from "./AppContext";

let mockFound: Promise<{ host: string; port: number; instanceId: string }[]> = Promise.resolve([]);
jest.mock("../connection/discovery", () => ({ discoverHubs: () => mockFound }));

describe("AppProvider", () => {
  it("lets a running sync finish before disconnecting from its hub", async () => {
    const h = await harness({ paired: true, mode: "paired" });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let hubCalls = 0;
    h.boot.transport = async () => {
      if (hubCalls++ === 0) await gate;
      throw new Error("unreachable");
    };
    const forgetHub = jest.fn(async () => undefined);
    h.boot.forgetHub = forgetHub;
    let app!: App;
    const Probe = () => {
      app = useApp();
      return null;
    };
    await renderApp(<Probe />, h);
    let syncing!: Promise<void>;
    let leaving!: Promise<void>;
    await act(async () => {
      syncing = app.sync.run();
      leaving = app.disconnect();
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(forgetHub).not.toHaveBeenCalled();
    await act(async () => {
      release();
      await syncing;
      await leaving;
    });
    expect(forgetHub).toHaveBeenCalled();
    await waitFor(() => expect(app.mode).toBe("standalone"));
  });

  it("shows the desktop's new address after a re-find, and a re-find after Disconnect saves nothing", async () => {
    const h = await harness({ paired: true, mode: "paired" });
    let live = "https://10.0.0.9:7443/";
    h.boot.transport = async (req) => {
      if (!req.url.startsWith(live)) throw new Error("unreachable");
      return { status: 200, body: "{}" };
    };
    const saveHub = jest.fn(async () => undefined);
    h.boot.saveHub = saveHub;
    let app!: App;
    const Probe = () => {
      app = useApp();
      return null;
    };
    await renderApp(<Probe />, h);
    mockFound = Promise.resolve([{ host: "10.0.0.9", port: 7443, instanceId: "inst-1" }]);
    await act(async () => void (await app.api!.get("/x")));
    await waitFor(() => expect(app.paired?.hub.baseUrl).toBe("https://10.0.0.9:7443"));

    let finish!: (f: { host: string; port: number; instanceId: string }[]) => void;
    mockFound = new Promise((r) => (finish = r));
    live = "https://10.0.0.7:7443/";
    saveHub.mockClear();
    let asking!: Promise<unknown>;
    await act(async () => {
      asking = app.api!.get("/x").catch(() => undefined);
      await app.disconnect();
      finish([{ host: "10.0.0.7", port: 7443, instanceId: "inst-1" }]);
      await asking;
    });
    expect(saveHub).not.toHaveBeenCalled();
    // The re-find did run and reach the desktop; it just must not save.
    expect(await asking).toEqual({});
    expect(app.paired).toBeNull();
  });
});
