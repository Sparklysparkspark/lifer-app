// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const job = { status: null as unknown, start: vi.fn(async () => true), refresh: vi.fn() };
const put = vi.fn(async (..._args: unknown[]) => ({ ok: true }));
const patch = vi.fn(async (..._args: unknown[]) => ({ ok: true }));
const show = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: {
    get: vi.fn(async () => ({})),
    put: (...args: unknown[]) => put(...args),
    patch: (...args: unknown[]) => patch(...args),
    post: vi.fn(async () => ({})),
  },
}));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ show, error: vi.fn(), success: vi.fn() }) }));
vi.mock("../../hooks/useJobPoll", () => ({
  useJobPoll: () => ({
    ...job,
    loadError: null,
    actionError: null,
    starting: false,
    cancelling: false,
    cancel: vi.fn(),
    clearActionError: vi.fn(),
  }),
}));

await import("../../i18n");
const { default: StraysPanel } = await import("./StraysPanel");
afterEach(cleanup);

const OWL = { id: "s-owl", common_name: "Barn Owl", scientific_name: "Tyto alba" };
const HAWK = { id: "s-hawk", common_name: "Red-tailed Hawk", scientific_name: "Buteo jamaicensis" };
const done = (strays: unknown[], wholeSet: unknown = null) => ({
  running: false,
  cancelled: false,
  error: null,
  finishedAt: 1,
  result: { speciesId: OWL.id, checked: 40, skipped: 3, strays, wholeSet },
});
const stray = (n: number) => ({ captureId: `c${n}`, photoId: `p${n}`, species: HAWK, matchPercent: 87 });
const renderIt = () =>
  render(
    <MemoryRouter>
      <StraysPanel species={OWL} startRequest={0} reload={() => {}} />
    </MemoryRouter>,
  );

describe("StraysPanel", () => {
  it("shows nothing until a check has run for this species", () => {
    job.status = { running: false, cancelled: false, error: null, result: null };
    const { container } = renderIt();
    expect(container.textContent).toBe("");
  });

  it("starts a check when the menu asks", () => {
    job.status = null;
    const { rerender } = renderIt();
    expect(job.start).not.toHaveBeenCalled();
    rerender(
      <MemoryRouter>
        <StraysPanel species={OWL} startRequest={1} reload={() => {}} />
      </MemoryRouter>,
    );
    expect(job.start).toHaveBeenCalledWith("/species/s-owl/strays");
  });

  it("lists a stray with its likely species; Change moves it and Keep remembers it", async () => {
    job.status = done([stray(1)]);
    renderIt();
    expect(screen.getByText("1 photo looks like another species")).toBeTruthy();
    expect(screen.getByText("87% match")).toBeTruthy();
    expect(screen.getByText("3 photos couldn't be checked")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change to Red-tailed Hawk" }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/captures/c1/reassign", { speciesId: HAWK.id }));
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/species/s-owl/strays/kept", { captureIds: ["c1"], kept: true }),
    );
    await waitFor(() => expect(show).toHaveBeenCalledWith("Kept as Barn Owl", expect.anything()));
  });

  it("says when the whole set is probably another species, and changes all of it", async () => {
    patch.mockClear();
    job.status = done([stray(1), stray(2), stray(3)], HAWK);
    renderIt();
    expect(screen.getByText("Most of these photos look like Red-tailed Hawk")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change all to Red-tailed Hawk" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(3));
  });

  it("pages a very long list", () => {
    job.status = done(Array.from({ length: 120 }, (_, i) => stray(i)));
    renderIt();
    expect(screen.getAllByRole("button", { name: "Keep" })).toHaveLength(50);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getAllByRole("button", { name: "Keep" })).toHaveLength(100);
  });
});
