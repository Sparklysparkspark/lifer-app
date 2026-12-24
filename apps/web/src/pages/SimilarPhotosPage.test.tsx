// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

const { default: SimilarPhotosPage } = await import("./SimilarPhotosPage");
const { ToastProvider } = await import("../components/ToastProvider");

const group = (captureId: string, names: object) => ({
  captureId,
  count: 4,
  speciesId: null,
  commonName: null,
  scientificName: null,
  firstTakenAt: "2026-05-04T12:00:00Z",
  lastTakenAt: "2026-05-04T12:00:05Z",
  takenAtZoned: false,
  previewPhotoIds: [],
  ...names,
});

describe("SimilarPhotosPage", () => {
  it("names a group with no species by its date once, and a species group by its species", async () => {
    get.mockResolvedValue({
      total: 2,
      groups: [group("c1", { speciesId: "s1", commonName: "Moose", scientificName: "Alces alces" }), group("c2", {})],
    });
    render(
      <MemoryRouter>
        <ToastProvider>
          <SimilarPhotosPage />
        </ToastProvider>
      </MemoryRouter>,
    );
    const row = async (id: string) =>
      (await screen.findByRole("link", { name: (_, el) => !!el.getAttribute("href")?.endsWith(id) })).closest("li")!
        .textContent!;
    expect(await row("c1")).toMatch(/^Moose.*2026/);
    const general = await row("c2");
    expect(general.match(/2026/g)).toHaveLength(1);
    expect(general).not.toMatch(/undefined|null|Unknown species/);
  });
});
