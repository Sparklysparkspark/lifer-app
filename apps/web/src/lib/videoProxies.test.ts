import { describe, expect, it } from "vitest";
import { timedProxyPairs, withProxies } from "./videoProxies";

const file = (name: string) => new File([new Uint8Array(1)], name);

describe("withProxies", () => {
  it("gives a RAW clip the MP4 or MOV of the same name, which stops being its own row", () => {
    const raw = file("A001C002.CRM");
    const proxy = file("A001C002.MP4");
    const other = file("A001C003.mp4");
    const { files, proxyOf } = withProxies([raw, proxy, other]);
    expect(files.map((f) => f.name)).toEqual(["A001C002.CRM", "A001C003.mp4"]);
    expect(proxyOf.get(raw)).toBe(proxy);
  });

  it("leaves a RAW clip alone when two files could be its proxy", () => {
    const raw = file("clip.braw");
    const { files, proxyOf } = withProxies([raw, file("clip.mov"), file("CLIP.mp4")]);
    expect(files).toHaveLength(3);
    expect(proxyOf.size).toBe(0);
  });
});

describe("withProxies, with a proxy suffix", () => {
  it("matches A001C002_Proxy.mp4 to A001C002.braw", () => {
    const raw = file("A001C002.braw");
    const proxy = file("A001C002_Proxy.mp4");
    expect(withProxies([raw, proxy]).proxyOf.get(raw)).toBe(proxy);
  });
});

describe("timedProxyPairs", () => {
  const row = (key: string, name: string, startedAt: string | null, durationSeconds: number | null) => ({
    key,
    file: file(name),
    status: "ready",
    clip: { startedAt, durationSeconds },
  });

  it("pairs a RAW clip with the one clip starting within 2 s and as long, whatever the names", () => {
    const pairs = timedProxyPairs([
      row("raw", "A001C002.CRM", "2026-05-01T10:00:00.000Z", 12.4),
      row("proxy", "MVI_0042.MP4", "2026-05-01T10:00:01.500Z", 12.3),
      row("other", "MVI_0043.MP4", "2026-05-01T10:05:00.000Z", 12.4),
    ]);
    expect(pairs).toEqual([["raw", "proxy"]]);
  });

  it("ignores a whole timezone step, as a RAW in local time beside a proxy in UTC", () => {
    const pairs = timedProxyPairs([
      row("raw", "clip.r3d", "2026-05-01T04:00:00.000Z", 30),
      row("proxy", "proxy.mov", "2026-05-01T10:00:01.000Z", 30.2),
    ]);
    expect(pairs).toEqual([["raw", "proxy"]]);
  });

  it("pairs nothing when the length differs or two clips could be the proxy", () => {
    expect(
      timedProxyPairs([
        row("raw", "a.braw", "2026-05-01T10:00:00Z", 10),
        row("p", "b.mp4", "2026-05-01T10:00:00Z", 11),
      ]),
    ).toEqual([]);
    expect(
      timedProxyPairs([
        row("raw", "a.braw", "2026-05-01T10:00:00Z", 10),
        row("p1", "b.mp4", "2026-05-01T10:00:01Z", 10),
        row("p2", "c.mp4", "2026-05-01T10:00:00Z", 10),
      ]),
    ).toEqual([]);
  });
});
