// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn(async () => ({ jobs: [] })));
vi.mock("../api/client", () => ({ api: { get }, apiPath: (p: string) => p }));
import { useImportJobs } from "./importJobs";

afterEach(cleanup);

it("looks once when shown, not again each time the page renders", async () => {
  const { rerender } = renderHook(() => useImportJobs());
  for (let i = 0; i < 5; i++) await act(async () => rerender());
  expect(get).toHaveBeenCalledTimes(1);
});
