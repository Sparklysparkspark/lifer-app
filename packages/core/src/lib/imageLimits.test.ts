import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { imageInput } from "./imageLimits.js";

describe("imageInput", () => {
  let dir = "";
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("hands sharp a file's bytes, never its path", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "lifer-image-input-"));
    const file = path.join(dir, "a.jpg");
    await writeFile(file, Buffer.from([0xff, 0xd8, 0xff]));
    expect(await imageInput(file)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  });

  it("passes bytes through", async () => {
    const bytes = new Uint8Array([1, 2]);
    expect(await imageInput(bytes)).toBe(bytes);
  });
});
