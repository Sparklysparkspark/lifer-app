import { describe, expect, it } from "vitest";
import { withProxies } from "./videoProxies";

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
