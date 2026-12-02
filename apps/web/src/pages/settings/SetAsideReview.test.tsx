// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.fn();
const get = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
}));
vi.mock("../../hooks/useReviewCount", () => ({ refreshReviewCount: vi.fn() }));
vi.mock("../../components/SpeciesPicker", () => ({
  default: ({ onSelect }: { onSelect: (r: object) => void }) => (
    <button onClick={() => onSelect({ id: "sp-other", scientific_name: "Sciurus niger", common_name: "Fox Squirrel" })}>
      picker
    </button>
  ),
}));

const { SetAsideList, default: SetAsideRow, OPEN_LEFT_OUT } = await import("./SetAsideReview");
const { ToastContext } = await import("../../hooks/useToast");
const toast = { show: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() };

const squirrels = [
  { id: "sp-a", scientificName: "Tamiasciurus hudsonicus", commonName: "American Red Squirrel" },
  { id: "sp-b", scientificName: "Sciurus vulgaris", commonName: "Eurasian Red Squirrel" },
  { id: "sp-c", scientificName: "Tamiasciurus fremonti", commonName: "Southwestern Red Squirrel" },
];
const file = (id: string, path: string) => ({
  id,
  path,
  contentHash: `hash-${id}`,
  status: "ambiguous" as const,
  looksLike: null as string | null,
  keywords: ["Red Squirrel", "Canada"],
  matchedTags: ["Red Squirrel"],
  candidates: squirrels,
  suggestion: null,
});

function renderList(files: ReturnType<typeof file>[]) {
  const onChanged = vi.fn(async () => {});
  render(
    <MemoryRouter>
      <ToastContext.Provider value={toast}>
        <SetAsideList files={files} onChanged={onChanged} />
      </ToastContext.Provider>
    </MemoryRouter>,
  );
  return onChanged;
}

describe("Photos set aside", () => {
  beforeEach(() => post.mockReset());

  it("leads with the file name and says why it was set aside", () => {
    const long = "/Volumes/Photo Drive/2024/Very long trip folder name to Yukon/IMG_0042.jpg";
    renderList([file("1", long)]);
    expect(screen.getByText("IMG_0042.jpg").closest("[title]")?.getAttribute("title")).toBe(long);
    expect(screen.getByText("Tagged Red Squirrel, which could be 3 species")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open IMG_0042.jpg" })).toBeTruthy();
  });

  it("imports a photo as the species picked with one click", async () => {
    post.mockResolvedValue({ imported: 1 });
    const onChanged = renderList([file("1", "/a/one.jpg"), file("2", "/b/two.jpg")]);
    fireEvent.click(screen.getAllByRole("button", { name: "American Red Squirrel" })[0]);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(post).toHaveBeenCalledWith("/library/set-aside/import", { ids: ["1"], speciesId: "sp-a" });
  });

  it("settles a folder of photos tagged the same way with one click, or one photo on its own", async () => {
    post.mockResolvedValue({ imported: 2 });
    renderList([file("1", "/a/one.jpg"), file("2", "/a/two.jpg")]);
    expect(screen.getByText("2 photos. Tagged Red Squirrel, which could be 3 species")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Eurasian Red Squirrel" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/library/set-aside/import", { ids: ["1", "2"], speciesId: "sp-b" }),
    );
    const photos = screen.getByRole("list", { name: "Photos in a" });
    fireEvent.click(within(photos).getAllByRole("button", { name: "Ignore" })[1]);
    await waitFor(() => expect(post).toHaveBeenCalledWith("/library/ignore", { contentHash: "hash-2" }));
  });

  it("takes another species from the picker, and ignores", async () => {
    post.mockResolvedValue({ imported: 1, ok: true });
    renderList([file("1", "/a/one.jpg")]);
    fireEvent.click(screen.getByRole("button", { name: "Choose species" }));
    fireEvent.click(screen.getByRole("button", { name: "picker" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/library/set-aside/import", { ids: ["1"], speciesId: "sp-other" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Ignore" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/library/ignore", { contentHash: "hash-1" }));
  });
});

describe("Photos without wildlife", () => {
  beforeEach(() => {
    post.mockReset();
    get.mockReset();
  });

  it("keeps them out of the review count, opens a group from a summary link, and imports one anyway", async () => {
    const leftOut = { notWildlife: 3214, maybeWildlife: 12 };
    const landscape = { ...file("9", "/trip/IMG_9.jpg"), status: "not_wildlife" as const, looksLike: "a landscape" };
    get.mockImplementation(async (url: string) =>
      url.includes("kind=notWildlife")
        ? { total: 3214, files: [landscape], leftOut }
        : { total: 0, files: [], leftOut },
    );
    post.mockResolvedValue({ queued: 1 });
    render(
      <MemoryRouter initialEntries={[{ pathname: "/settings/library", state: { [OPEN_LEFT_OUT]: "notWildlife" } }]}>
        <ToastContext.Provider value={toast}>
          <SetAsideRow reloadKey={1} />
        </ToastContext.Provider>
      </MemoryRouter>,
    );
    expect(await screen.findByText("3,226 photos a folder import skipped. Import any of them anyway.")).toBeTruthy();
    expect(screen.queryByText("Photos set aside")).toBeNull();
    expect(screen.getByRole("button", { name: "Maybe wildlife (12)" }).getAttribute("aria-expanded")).toBe("false");
    expect(await screen.findByText("Looks like a landscape")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Import anyway" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/library/set-aside/import-anyway", { ids: ["9"] }));
    fireEvent.click(screen.getByRole("button", { name: "Import all 3,214" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/library/set-aside/import-anyway", { kind: "notWildlife" }));
  });

  it("offers an Undo that takes the whole import back", async () => {
    const leftOut = { notWildlife: 2, maybeWildlife: 0 };
    const landscape = { ...file("9", "/trip/IMG_9.jpg"), status: "not_wildlife" as const };
    get.mockResolvedValue({ total: 2, files: [landscape], leftOut });
    post.mockImplementation(async (url: string) =>
      url.endsWith("/undo") ? { restored: 2, trashed: 1 } : { queued: 2, batchId: "b1" },
    );
    toast.show.mockReset();
    render(
      <MemoryRouter initialEntries={[{ pathname: "/settings/library", state: { [OPEN_LEFT_OUT]: "notWildlife" } }]}>
        <ToastContext.Provider value={toast}>
          <SetAsideRow reloadKey={1} />
        </ToastContext.Provider>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Import all 2" }));
    await waitFor(() => expect(toast.show).toHaveBeenCalled());
    const [message, options] = toast.show.mock.calls[0] as [string, { actions: { label: string; onClick(): void }[] }];
    expect(message).toBe("2 photos sent to import");
    expect(options.actions[0].label).toBe("Undo");
    options.actions[0].onClick();
    await waitFor(() => expect(post).toHaveBeenCalledWith("/library/set-aside/import-anyway/b1/undo"));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("2 photos left out again"));
  });
});
