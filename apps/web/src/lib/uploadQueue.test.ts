import { beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.fn();
vi.mock("../api/client", () => ({
  api: { post: (...args: unknown[]) => post(...args) },
  ApiError: class ApiError extends Error {
    constructor(
      readonly status: number,
      message: string,
    ) {
      super(message);
    }
  },
}));
vi.mock("./tusUpload", () => ({ uploadFile: vi.fn() }));

const { suggestSpeciesFromVideo } = await import("./uploadQueue");
const { ApiError } = await import("../api/client");

describe("video species suggestions", () => {
  beforeEach(() => post.mockReset());

  it("asks by uploadId and sends the file again only after a 410", async () => {
    const gone = new ApiError(410, "gone");
    post.mockRejectedValueOnce(gone).mockResolvedValueOnce({ suggestions: [], uploadId: "u2" });
    const upload = vi.fn(async (fresh: boolean) => (fresh ? "u2" : "u1"));
    const res = await suggestSpeciesFromVideo(upload, "region-1");
    expect(res.uploadId).toBe("u2");
    expect(upload.mock.calls).toEqual([[false], [true]]);
    const forms = post.mock.calls.map(([path, form]) => [
      path,
      (form as FormData).get("uploadId"),
      (form as FormData).get("regionId"),
      (form as FormData).has("file"),
    ]);
    expect(forms).toEqual([
      ["/captures/suggest-species-from-video", "u1", "region-1", false],
      ["/captures/suggest-species-from-video", "u2", "region-1", false],
    ]);
  });

  it("passes other errors through without resending", async () => {
    post.mockRejectedValueOnce(new ApiError(500, "nope"));
    const upload = vi.fn(async () => "u1");
    await expect(suggestSpeciesFromVideo(upload, null)).rejects.toThrow("nope");
    expect(upload).toHaveBeenCalledTimes(1);
  });
});
