// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const put = vi.fn();
const post = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: {
    get: (...a: unknown[]) => get(...a),
    put: (...a: unknown[]) => put(...a),
    post: (...a: unknown[]) => post(...a),
  },
}));
const save = vi.fn();
const setting = { value: false as boolean | null, saving: false, error: null, save };
vi.mock("../pages/settings/useServerSetting", () => ({ useServerSetting: () => setting }));
vi.mock("./AddOtherTaxaModal", () => ({
  default: ({ initialQuery }: { initialQuery: string }) => (
    <div role="dialog">iNaturalist search for {initialQuery}</div>
  ),
}));

const { default: SpeciesPicker } = await import("./SpeciesPicker");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function renderPicker(props: Partial<Parameters<typeof SpeciesPicker>[0]> = {}) {
  render(
    <MemoryRouter>
      <SpeciesPicker ariaLabel="Species" onSelect={() => {}} {...props} />
    </MemoryRouter>,
  );
  return screen.getByRole("combobox", { name: "Species" });
}

describe("SpeciesPicker", () => {
  it("turns on the iNaturalist search in place and opens it with what was typed", async () => {
    get.mockResolvedValue({ results: [] });
    save.mockResolvedValue(undefined);
    const field = renderPicker();
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "jewel beetle" } });
    const turnOn = await screen.findByRole("button", { name: /Search iNaturalist for any species/ }, { timeout: 2000 });
    fireEvent.click(turnOn);
    await waitFor(() => expect(save).toHaveBeenCalledWith(true));
    expect((await screen.findByRole("dialog")).textContent).toContain("jewel beetle");
  });

  it("calls onCancel on Escape with nothing typed and no list open, and on leaving", async () => {
    get.mockResolvedValue({ results: [] });
    const onCancel = vi.fn();
    const field = renderPicker({ onCancel });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    fireEvent.blur(field);
    act(() => vi.advanceTimersByTime(200));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("lists iNaturalist hybrids after the library's species and adds the one picked", async () => {
    get.mockImplementation((path: string) =>
      Promise.resolve(
        path.startsWith("/species/hybrid-search")
          ? {
              results: [
                {
                  inatTaxonId: 624969,
                  scientificName: "Egretta garzetta × gularis",
                  commonName: "Little Egret × Western Reef-Heron",
                },
              ],
            }
          : { results: [{ id: "e1", scientific_name: "Egretta garzetta", common_name: "Little Egret" }] },
      ),
    );
    post.mockResolvedValue({ speciesId: "h1" });
    const onSelect = vi.fn();
    const field = renderPicker({ onSelect });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "little egret x" } });
    const hybrid = await screen.findByRole("option", { name: /Western Reef-Heron.*Hybrid/ }, { timeout: 2000 });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Little Egret Egretta garzetta",
      expect.stringContaining("Hybrid"),
      "Add \u201clittle egret x\u201d as a custom entry",
    ]);
    fireEvent.mouseDown(hybrid);
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "h1", kind: "hybrid" })));
    expect(post).toHaveBeenCalledWith("/species/hybrid", { inatTaxonId: 624969 });
  });

  it("never asks iNaturalist for a one-word query", async () => {
    get.mockResolvedValue({ results: [] });
    const field = renderPicker();
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "egret" } });
    await screen.findByRole("option", { name: /as a custom entry/ }, { timeout: 2000 });
    await new Promise((r) => setTimeout(r, 500));
    expect(get.mock.calls.some(([p]) => String(p).startsWith("/species/hybrid-search"))).toBe(false);
  });
});
