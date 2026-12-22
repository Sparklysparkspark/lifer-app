import { afterEach, describe, expect, it } from "vitest";
import {
  initLocalPreviews,
  previewFailed,
  previewLoaded,
  previewSrc,
  refreshLocalPreviews,
  resetLocalPreviewsForTests,
} from "./localPreviews";

const USER = "eeeeeeee-0000-4000-8000-000000000001";
const ID = "0a1b2c3d-0000-4000-8000-00000000abcd";
let size = "medium";
const calls: unknown[] = [];
const invoke = async (cmd: string, args?: unknown) => {
  calls.push(args);
  return cmd === "preview_cache_config" ? { base: "lifer-preview://localhost", userId: USER, size } : null;
};

afterEach(() => {
  resetLocalPreviewsForTests();
  size = "medium";
  calls.length = 0;
});

describe("localPreviews", () => {
  it("leaves every URL alone outside the desktop app or for another account", async () => {
    await initLocalPreviews(null, USER);
    expect(previewSrc(`/api/photos/${ID}/thumb`)).toBe(`/api/photos/${ID}/thumb`);
    await initLocalPreviews(invoke, "eeeeeeee-0000-4000-8000-000000000002");
    expect(previewSrc(`/api/photos/${ID}/thumb`)).toBe(`/api/photos/${ID}/thumb`);
  });

  it("maps the copies the chosen size keeps, crops included, and nothing else", async () => {
    await initLocalPreviews(invoke, USER);
    expect(previewSrc(`/api/photos/${ID}/thumb`)).toBe(`lifer-preview://localhost/${ID}/thumb?u=${USER}`);
    expect(previewSrc(`/api/photos/${ID}/card?x=1&y=2&size=30&w=320`)).toBe(
      `lifer-preview://localhost/${ID}/card?x=1&y=2&size=30&w=320&u=${USER}`,
    );
    for (const url of [`/api/photos/${ID}/display`, `/api/photos/${ID}/original`, "https://example.org/a.jpg"]) {
      expect(previewSrc(url)).toBe(url);
    }
    size = "large";
    await refreshLocalPreviews();
    expect(previewSrc(`/api/photos/${ID}/display`)).toBe(`lifer-preview://localhost/${ID}/display?u=${USER}`);
  });

  it("tells the app who is signed in, signed out included", async () => {
    await initLocalPreviews(invoke, USER);
    await initLocalPreviews(invoke, null);
    expect(calls).toEqual([{ userId: USER }, { userId: null }]);
    expect(previewSrc(`/api/photos/${ID}/thumb`)).toBe(`/api/photos/${ID}/thumb`);
  });

  it("retries from the server whenever the image really tried the cache", async () => {
    await initLocalPreviews(invoke, USER);
    const urls = ["thumb", "medium", "card?x=1&y=1&size=9"].map((k) => `/api/photos/${ID}/${k}`);
    const tried = urls.map(previewSrc);
    // The same photo in two places: both retry, not just the first to fail.
    expect(previewFailed(urls[0]!, tried[0])).toBe(true);
    expect(previewFailed(urls[0]!, tried[0])).toBe(true);
    // Images started on the cache before it turned itself off still retry after.
    expect(previewFailed(urls[1]!, tried[1])).toBe(true);
    expect(previewFailed(urls[2]!, tried[2])).toBe(true);
    expect(previewSrc(urls[1]!)).toBe(urls[1]);
    expect(previewFailed(urls[0]!, "lifer-preview://localhost/x")).toBe(true);
    expect(previewFailed(urls[1]!, `http://lifer-preview.localhost/${ID}/medium?u=${USER}`)).toBe(true);
    // The server's own copy failing (as the browser reports it, a full address) is not the cache's.
    expect(previewFailed(urls[1]!, `https://nas.example${urls[1]}`)).toBe(false);
  });

  it("drops a slow answer for an account the page has since left", async () => {
    let answer: (v: unknown) => void = () => {};
    const slow = () => new Promise((resolve) => (answer = resolve));
    const first = initLocalPreviews(slow, USER);
    await initLocalPreviews(invoke, null);
    answer({ base: "lifer-preview://localhost", userId: USER, size });
    await first;
    expect(previewSrc(`/api/photos/${ID}/thumb`)).toBe(`/api/photos/${ID}/thumb`);
  });

  it("sends a failed copy to the server, and turns the cache off if it never worked", async () => {
    await initLocalPreviews(invoke, USER);
    const a = `/api/photos/${ID}/thumb`;
    const b = `/api/photos/${ID}/medium`;
    previewLoaded(previewSrc(b));
    expect(previewFailed(a)).toBe(true);
    expect(previewSrc(a)).toBe(a);
    expect(previewSrc(b)).not.toBe(b);
    // The server's own URL failing is not the cache's failure.
    expect(previewFailed(a)).toBe(false);

    resetLocalPreviewsForTests();
    await initLocalPreviews(invoke, USER);
    // One missing photo leaves the cache on; several failures with no success turn it off.
    expect(previewFailed(a)).toBe(true);
    expect(previewSrc(b)).not.toBe(b);
    previewFailed(`/api/photos/${ID}/card?x=1&y=1&size=9`);
    previewFailed(b);
    const c = `/api/photos/${ID}/thumb?v=2`;
    expect(previewSrc(c)).toBe(c);
  });
});
