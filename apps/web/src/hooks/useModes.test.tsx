// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

let answer: (value: unknown) => void = () => {};
const get = vi.fn(() => new Promise((resolve) => (answer = resolve)));
vi.mock("../api/client", () => ({ api: { get: () => get() } }));

const { useModes } = await import("./useModes");
const { resetSettingsCache } = await import("./useSettings");

describe("useModes", () => {
  afterEach(() => {
    cleanup();
    resetSettingsCache();
  });

  it("is Wildlife before settings load, then the account's modes", async () => {
    const { result } = renderHook(() => useModes());
    expect(result.current).toEqual(["wildlife"]);
    answer({ modes: ["general", "sports"], libraryRoots: [] });
    await waitFor(() => expect(result.current).toEqual(["general", "sports"]));
    expect(get).toHaveBeenCalledTimes(1);
  });
});
