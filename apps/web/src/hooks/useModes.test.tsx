// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, vi } from "vitest";
import { AuthContext, type AuthContextValue } from "./useAuth";
import { itWildlifeAlone } from "../i18n/testModes";

let answer: (value: unknown) => void = () => {};
const get = vi.fn(() => new Promise((resolve) => (answer = resolve)));
vi.mock("../api/client", () => ({ api: { get: () => get() } }));

const { useModes } = await import("./useModes");
const { resetSettingsCache } = await import("./useSettings");

describe("useModes", () => {
  afterEach(() => {
    cleanup();
    resetSettingsCache();
    get.mockClear();
  });

  itWildlifeAlone("is Wildlife before settings load, then the account's modes", async () => {
    const { result } = renderHook(() => useModes());
    expect(result.current).toEqual(["wildlife"]);
    answer({ modes: ["general", "sports"], libraryRoots: [] });
    await waitFor(() => expect(result.current).toEqual(["general", "sports"]));
    expect(get).toHaveBeenCalledTimes(1);
  });

  itWildlifeAlone("asks for nothing while signed out, then loads once someone signs in", async () => {
    let auth = { user: null } as unknown as AuthContextValue;
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(AuthContext.Provider, { value: auth }, children);
    const { result, rerender } = renderHook(() => useModes(), { wrapper });
    expect(result.current).toEqual(["wildlife"]);
    expect(get).not.toHaveBeenCalled();

    auth = { user: { id: "u1" } } as unknown as AuthContextValue;
    rerender();
    answer({ modes: ["general"], libraryRoots: [] });
    await waitFor(() => expect(result.current).toEqual(["general"]));
    expect(get).toHaveBeenCalledTimes(1);
  });
});
