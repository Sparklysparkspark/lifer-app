// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a) },
}));

const { default: SportsStats } = await import("./SportsStats");
const { resetAccountCaches } = await import("../../lib/resource");

const players = Array.from({ length: 30 }, (_, i) => ({ name: `Player ${i + 1}`, count: 100 - i }));

beforeEach(() => {
  resetAccountCaches();
  get.mockReset();
  get.mockResolvedValue({
    events: [{ id: "e1", name: "Riverside Lions v Tigers", count: 12 }],
    seasons: [],
    players,
  });
});

describe("SportsStats", () => {
  it("lists the top 20, opens the rest on Show all, and says when a list is empty", async () => {
    render(
      <MemoryRouter>
        <SportsStats includeRaw range={null} />
      </MemoryRouter>,
    );
    expect((await screen.findByRole("link", { name: /Riverside Lions v Tigers/ })).getAttribute("href")).toBe(
      "/gallery?event=e1",
    );
    expect(screen.getByRole("link", { name: /^Player 20,/ }).getAttribute("href")).toBe(
      "/gallery?facet=Player%7CPlayer+20",
    );
    expect(screen.queryByRole("link", { name: /^Player 21,/ })).toBeNull();
    expect(screen.getByText("No seasons yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all 30" }));
    expect(screen.getByRole("link", { name: /^Player 30,/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Find a player"), { target: { value: "30" } });
    expect(screen.getAllByRole("link", { name: /^Player/ })).toHaveLength(1);
    expect(get.mock.calls[0][0]).toBe("/stats/sports");
  });
});
