// @vitest-environment jsdom
import { act, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const load = vi.hoisted(() => ({ fail: true }));
vi.mock("./PhotoVersions", () => {
  if (load.fail) throw new Error("chunk missing");
  return { PhotoVersionsHost: () => <p>Versions panel</p> };
});
vi.mock("../lib/ignore", () => ({ ignore: () => () => {} }));

const { photoVersionsPanel } = await import("../lib/photoVersions");
const { default: LazyPhotoVersionsHost } = await import("./LazyPhotoVersionsHost");

describe("LazyPhotoVersionsHost", () => {
  it("closes the panel when its code can't load, and loads it on the next open", async () => {
    render(<LazyPhotoVersionsHost />);
    act(() => photoVersionsPanel.set({ captureId: "a" }));
    await waitFor(() => expect(photoVersionsPanel.get()).toBeNull());
    expect(screen.queryByText("Versions panel")).toBeNull();

    load.fail = false;
    act(() => photoVersionsPanel.set({ captureId: "a" }));
    expect(await screen.findByText("Versions panel")).toBeTruthy();
  });
});
