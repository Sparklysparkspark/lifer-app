import { describe, expect, it } from "vitest";
import type { PairedHub, TransportRequest } from "../connection/pair";
import { createHubApi, HubUnreachable } from "./hubApi";

const paired: PairedHub = {
  token: "t",
  hub: {
    kind: "desktop",
    instanceId: "inst-1",
    baseUrl: "https://192.168.1.5:7443",
    fallbackUrls: [],
    certSha256: "pin",
    deviceId: "d",
    scopes: [],
  },
};

describe("createHubApi", () => {
  it("finds a desktop on its new address by instance id, keeps the pin, and saves the address", async () => {
    const seen: TransportRequest[] = [];
    const saved: PairedHub[] = [];
    const api = createHubApi(
      paired,
      async (req) => {
        seen.push(req);
        if (!req.url.startsWith("https://192.168.1.9:7443")) throw new Error("no route");
        return { status: 200, body: '{"ok":true}' };
      },
      {
        discover: async () => [
          { host: "192.168.1.7", port: 7443, instanceId: "someone-else" },
          { host: "192.168.1.9", port: 7443, instanceId: "inst-1" },
        ],
        save: async (p) => void saved.push(p),
      },
    );
    expect(await api.get("/sync/preferences")).toEqual({ ok: true });
    expect(seen.at(-1)).toMatchObject({ url: "https://192.168.1.9:7443/api/sync/preferences", certSha256: "pin" });
    expect(seen.some((r) => r.url.includes("192.168.1.7"))).toBe(false);
    expect(saved[0].hub).toMatchObject({
      baseUrl: "https://192.168.1.9:7443",
      fallbackUrls: ["https://192.168.1.5:7443"],
    });
  });

  it("stays unreachable when discovery finds nothing new, and does not look again straight away", async () => {
    let looks = 0;
    const api = createHubApi(
      paired,
      async () => {
        throw new Error("no route");
      },
      {
        discover: async () => {
          looks++;
          return [];
        },
        save: async () => undefined,
      },
    );
    await expect(api.get("/x")).rejects.toBeInstanceOf(HubUnreachable);
    await expect(api.get("/x")).rejects.toBeInstanceOf(HubUnreachable);
    expect(looks).toBe(1);
  });
});
