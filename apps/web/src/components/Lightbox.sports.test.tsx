// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const get = vi.fn(async (path: string) =>
  path.startsWith("/sports/teams/")
    ? { roster: [{ name: "Sam Lee", number: "23", teamId: "t1", seasonId: null }] }
    : path.startsWith("/sports/teams")
      ? { teams: [{ id: "t1", name: "Riverside Lions" }] }
      : { players: [], checklists: [] },
);
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { get: (path: string) => get(path) },
}));
vi.mock("../hooks/useModes", () => ({ useModes: () => ["general", "sports"] }));

const { default: Lightbox } = await import("./Lightbox");
const { ToastContext } = await import("../hooks/useToast");
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };

function show(domain: "sports" | "general") {
  const onTagsChange = vi.fn();
  render(
    <MemoryRouter>
      <ToastContext.Provider value={toast}>
        <Lightbox
          slides={[{ url: "/a.jpg", captureId: "c1", domain, tags: [], onTagsChange }]}
          index={0}
          onIndexChange={() => {}}
          onClose={() => {}}
        />
      </ToastContext.Provider>
    </MemoryRouter>,
  );
  return onTagsChange;
}

describe("Lightbox tag field in Sports", () => {
  it("expands a typed number to the player who wears it", async () => {
    const onTagsChange = show("sports");
    await waitFor(() => expect(get).toHaveBeenCalledWith("/sports/teams/t1/roster"));
    const input = screen.getByPlaceholderText("Add a tag");
    fireEvent.change(input, { target: { value: "#23" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(onTagsChange).toHaveBeenCalled());
    expect(onTagsChange.mock.calls[0][0]).toContain("Player|Sam Lee");
  });

  it("leaves a General photo's tag field alone", () => {
    get.mockClear();
    show("general");
    expect(get.mock.calls.some(([path]) => path.startsWith("/sports"))).toBe(false);
  });
});
