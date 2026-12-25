// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
// Calls without request options read as the plain (path, body) they are.
const bare = (a: unknown[]) => (a.length > 2 && a.at(-1) === undefined ? a.slice(0, -1) : a);
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: {
    get: (...a: unknown[]) => get(...a),
    post: (...a: unknown[]) => post(...bare(a)),
    patch: (...a: unknown[]) => patch(...bare(a)),
  },
}));
vi.mock("../hooks/useReviewCount", () => ({
  refreshReviewCount: vi.fn(),
  holdReviewCount: () => () => {},
  useReviewCounts: () => ({ suggested: 0, setAside: 0 }),
}));
// The picker's search is out of scope: one click picks a fixed species.
vi.mock("../components/SpeciesPicker", () => ({
  default: ({ onSelect, ariaLabel }: { onSelect: (r: object) => void; ariaLabel: string }) => (
    <button
      onClick={() => onSelect({ id: "sp-gull", commonName: "Glaucous Gull", scientificName: "Larus hyperboreus" })}
    >
      {ariaLabel}
    </button>
  ),
}));
// Compare's own behaviour has its own tests: here one click confirms the photos it was opened on.
vi.mock("../components/importReview/ImportCompareView", () => ({
  default: ({
    target,
    onConfirm,
  }: {
    target: { key: string; group: string[] | null };
    onConfirm: (keys: string[], s: object) => void;
  }) => (
    <button
      onClick={() =>
        onConfirm(target.group ?? [target.key], { id: "sp-ref", scientific_name: "Larus", common_name: "Gull" })
      }
    >
      compare stub
    </button>
  ),
}));
let modes = ["wildlife"];
vi.mock("../hooks/useModes", () => ({ useModes: () => modes }));
let view = "wildlife";
vi.mock("../hooks/useViewMode", () => ({ useViewMode: () => ({ view }) }));
const openViewer = vi.fn();
vi.mock("../components/Lightbox", () => ({ useLightbox: () => ({ open: openViewer, node: null }) }));

const { default: ReviewPage } = await import("./ReviewPage");
const { ToastContext } = await import("../hooks/useToast");

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
const encounter = (id: string, name: string) => ({
  speciesId: `sp-${id}`,
  scientificName: name,
  commonName: name,
  regionId: null,
  captureIds: [`cap-${id}`],
  photoIds: [`photo-${id}`],
  count: 1,
  earliestTakenAt: null,
  latestTakenAt: null,
  lowestPercent: 90,
  coverPhotoId: `photo-${id}`,
  possibleLifer: false,
});

const noFiles = { total: 0, files: [], leftOut: { notWildlife: 0, maybeWildlife: 0 }, ignored: 0 };
const squirrels = [
  { id: "sp-red", scientificName: "Tamiasciurus hudsonicus", commonName: "American Red Squirrel" },
  { id: "sp-eur", scientificName: "Sciurus vulgaris", commonName: "Eurasian Red Squirrel" },
];
const setAside = (id: string, path: string, groupSize = 1) => ({
  id,
  path,
  contentHash: `hash-${id}`,
  status: "ambiguous" as const,
  looksLike: null,
  keywords: ["Red Squirrel"],
  matchedTags: ["Red Squirrel"],
  candidates: squirrels,
  suggestion: null,
  groupSize,
  groupKey: path.replace(/\/[^/]*$/, ""),
});
let filesReply: object = noFiles;
let foldersReply: object = { folders: [], ignored: [] };
let encounters = [encounter("a", "Osprey"), encounter("b", "Merlin")];

beforeEach(() => {
  vi.clearAllMocks();
  modes = ["wildlife"];
  view = "wildlife";
  filesReply = noFiles;
  foldersReply = { folders: [], ignored: [] };
  encounters = [encounter("a", "Osprey"), encounter("b", "Merlin")];
  get.mockImplementation((path: string) =>
    path === "/library/set-aside/folders"
      ? Promise.resolve(foldersReply)
      : path === "/identifications/suggested"
        ? Promise.resolve({
            suggestedCount: encounters.length,
            confirmedCount: 0,
            encounterCount: encounters.length,
            encounters,
          })
        : path.startsWith("/library/set-aside")
          ? Promise.resolve(filesReply)
          : Promise.resolve({ suggestions: [] }),
  );
  post.mockResolvedValue({ ok: true, confirmed: 1 });
  patch.mockResolvedValue({});
});
afterEach(() => vi.useRealTimers());

function renderPage() {
  return render(
    <ToastContext.Provider value={toast}>
      <MemoryRouter>
        <ReviewPage />
      </MemoryRouter>
    </ToastContext.Provider>,
  );
}
const lastToastUndo = () => vi.mocked(toast.show).mock.calls.at(-1)![1]!.actions![0].onClick;

describe("ReviewPage", () => {
  it("confirms at once on screen, sends it only once Undo has passed, and Undo brings it back", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Confirm 1 photo" }));
    expect(screen.getByRole("heading", { name: "Merlin" })).toBeTruthy();
    expect(vi.mocked(toast.show).mock.calls.at(-1)![0]).toBe("Confirmed 1 photo as Osprey");
    act(() => lastToastUndo()());
    expect(screen.getByRole("heading", { name: "Osprey" })).toBeTruthy();

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "Confirm 1 photo" }));
    expect(post).not.toHaveBeenCalled();
    await act(async () => void vi.advanceTimersByTime(8000));
    expect(post).toHaveBeenCalledWith("/identifications/confirm", { captureIds: ["cap-a"] });
  });

  it("files a sighting as any species from the picker", async () => {
    renderPage();
    const other = await screen.findByRole("button", { name: "Another species" });
    vi.useFakeTimers();
    fireEvent.click(other);
    expect(vi.mocked(toast.show).mock.calls.at(-1)![0]).toBe("Filed 1 photo as Glaucous Gull");
    await act(async () => void vi.advanceTimersByTime(8000));
    expect(patch).toHaveBeenCalledWith(expect.stringContaining("cap-a"), { speciesId: "sp-gull" });
  });

  it("opens the shown photo full size", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Osprey" }));
    expect(openViewer).toHaveBeenCalledWith([expect.objectContaining({ url: "/api/photos/photo-a/display" })], 0);
  });

  it("lists photos an import set aside after the sightings, each with why and its species", async () => {
    const long = `/Volumes/Photo Drive/${"Very long trip folder ".repeat(8)}/IMG_0042.jpg`;
    filesReply = { total: 1, files: [setAside("f1", long)], leftOut: noFiles.leftOut };
    renderPage();
    expect(await screen.findByText("Need a species")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /IMG_0042\.jpg/ }));
    expect(screen.getByRole("heading", { name: "IMG_0042.jpg" })).toBeTruthy();
    expect(screen.getByText("Tagged Red Squirrel, which could be 2 species")).toBeTruthy();
    expect(screen.getByRole("button", { name: "1. American Red Squirrel" })).toBeTruthy();
  });

  it("imports a set-aside photo as the species picked, once Undo has passed, or ignores it", async () => {
    encounters = [];
    filesReply = {
      total: 2,
      files: [setAside("f1", "/a/one.jpg"), setAside("f2", "/b/two.jpg")],
      leftOut: noFiles.leftOut,
    };
    renderPage();
    const pick = await screen.findByRole("button", { name: "2. Eurasian Red Squirrel" });
    vi.useFakeTimers();
    fireEvent.click(pick);
    expect(screen.getByRole("heading", { name: "two.jpg" })).toBeTruthy();
    expect(vi.mocked(toast.show).mock.calls.at(-1)![0]).toBe("Imported 1 photo as Eurasian Red Squirrel");
    fireEvent.click(screen.getByRole("button", { name: "Ignore" }));
    expect(post).not.toHaveBeenCalled();
    await act(async () => void vi.advanceTimersByTime(8000));
    expect(post).toHaveBeenCalledWith("/library/set-aside/import", { ids: ["f1"], speciesId: "sp-eur" });
    expect(post).toHaveBeenCalledWith("/library/ignore", { contentHash: "hash-f2" });
  });

  it("adds a set-aside photo as General with General on, moving on to the next", async () => {
    encounters = [];
    filesReply = {
      total: 2,
      files: [setAside("f1", "/a/one.jpg"), setAside("f2", "/b/two.jpg")],
      leftOut: noFiles.leftOut,
    };
    const { unmount } = renderPage();
    await screen.findByRole("heading", { name: "one.jpg" });
    expect(screen.queryByRole("button", { name: "Add as General photos" })).toBeNull();
    unmount();

    modes = ["wildlife", "general"];
    post.mockResolvedValue({ queued: 1, batchId: "g1" });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Add as General photos" }));
    expect(screen.getByRole("heading", { name: "two.jpg" })).toBeTruthy();
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith("/library/set-aside/add-as-general", { ids: ["f1"] }));
  });

  it("lists ignored photos only when there are some, and Stop ignoring brings them back", async () => {
    const { unmount } = renderPage();
    await screen.findByRole("heading", { name: "Osprey" });
    expect(screen.queryByRole("button", { name: /^Ignored/ })).toBeNull();
    unmount();

    const long = `/Volumes/Card/${"Very long folder name ".repeat(20)}/${"x".repeat(300)}.jpg`;
    const hidden = { ...noFiles, total: 2, files: [setAside("f1", long), setAside("f2", "/Trip/b.jpg")], ignored: 2 };
    get.mockImplementation((path: string) =>
      path === "/identifications/suggested"
        ? Promise.resolve({ suggestedCount: 0, confirmedCount: 0, encounterCount: 0, encounters: [] })
        : path === "/library/set-aside/folders"
          ? Promise.resolve(foldersReply)
          : path.includes("kind=ignored")
            ? Promise.resolve(hidden)
            : Promise.resolve({ ...noFiles, ignored: 2 }),
    );
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Ignored (2)" }));
    expect(await screen.findByText("b.jpg")).toBeTruthy();
    expect(screen.getByText(`${"x".repeat(300)}.jpg`)).toBeTruthy();

    fireEvent.click(screen.getAllByRole("button", { name: "Stop ignoring" })[0]);
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith("/library/set-aside/unignore", { ids: ["f1"] }));
    const all = screen.getByRole<HTMLButtonElement>("button", { name: "Stop ignoring all 2" });
    await vi.waitFor(() => expect(all.disabled).toBe(false));
    fireEvent.click(all);
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith("/library/set-aside/unignore", { all: true }));
  });

  it("ignores folders from the folder view, a parent with its subfolders, and Undo brings them back", async () => {
    encounters = [];
    filesReply = {
      ...noFiles,
      total: 3,
      files: [
        setAside("f1", "/Shoots/Keep/c.jpg"),
        setAside("f2", "/Shoots/Misc/a.jpg"),
        setAside("f3", "/Shoots/Misc/Sub/b.jpg"),
      ],
    };
    foldersReply = {
      folders: [
        { path: "/Shoots/Keep", count: 1 },
        { path: "/Shoots/Misc", count: 1 },
        { path: "/Shoots/Misc/Sub", count: 1 },
      ],
      ignored: [],
    };
    post.mockImplementation((path: string) =>
      Promise.resolve(path === "/library/set-aside/folders/ignore" ? { ignored: 2 } : { ok: true }),
    );
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Folders" }));
    // Where two branches meet, a parent holds them, with every photo under it counted.
    fireEvent.click(await screen.findByRole("button", { name: "Show what's in /Shoots" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /^Misc/ }));
    fireEvent.click(screen.getByRole("button", { name: "Show what's in Misc" }));
    const sub = screen.getByRole<HTMLInputElement>("checkbox", { name: /^Sub/ });
    expect([sub.checked, sub.disabled]).toEqual([true, true]);
    // Enter in the filter filters: it doesn't submit the dialog. fireEvent answers false once it's prevented.
    expect(fireEvent.keyDown(screen.getByPlaceholderText("Filter by name"), { key: "Enter" })).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Ignore 1 folder" }));
    await vi.waitFor(() =>
      expect(post).toHaveBeenCalledWith("/library/set-aside/folders/ignore", { paths: ["/Shoots/Misc"] }),
    );
    await vi.waitFor(() => expect(vi.mocked(toast.show).mock.calls.at(-1)![0]).toBe("Ignored 1 folder (2 photos)"));
    lastToastUndo()();
    await vi.waitFor(() =>
      expect(post).toHaveBeenCalledWith("/library/set-aside/folders/unignore", { paths: ["/Shoots/Misc"] }),
    );

    // From the photo shown: its own folder.
    fireEvent.click(screen.getByRole("button", { name: "Ignore folder" }));
    await vi.waitFor(() =>
      expect(post).toHaveBeenCalledWith("/library/set-aside/folders/ignore", { paths: ["/Shoots/Keep"] }),
    );
  });

  it("says so and lists the photo again when it wasn't imported", async () => {
    encounters = [];
    filesReply = { total: 1, files: [setAside("f1", "/a/one.jpg")], leftOut: noFiles.leftOut };
    post.mockResolvedValue({ imported: 0, gone: 0 });
    renderPage();
    const pick = await screen.findByRole("button", { name: "2. Eurasian Red Squirrel" });
    vi.useFakeTimers();
    fireEvent.click(pick);
    const loads = get.mock.calls.filter(([p]) => String(p).startsWith("/library/set-aside")).length;
    await act(async () => void vi.advanceTimersByTime(8000));
    expect(toast.info).toHaveBeenCalledWith("1 photo wasn't imported. Its drive may be unplugged.");
    expect(get.mock.calls.filter(([p]) => String(p).startsWith("/library/set-aside")).length).toBe(loads + 1);
  });

  it("says a photo no longer in its folder was removed, not that it comes back", async () => {
    encounters = [];
    filesReply = { total: 1, files: [setAside("f1", "/a/one.jpg")], leftOut: noFiles.leftOut };
    post.mockResolvedValue({ imported: 0, gone: 1 });
    renderPage();
    const pick = await screen.findByRole("button", { name: "2. Eurasian Red Squirrel" });
    vi.useFakeTimers();
    fireEvent.click(pick);
    await act(async () => void vi.advanceTimersByTime(8000));
    expect(vi.mocked(toast.info).mock.calls).toEqual([
      ["1 photo is no longer in its folder, so it was removed from Review."],
    ]);
  });

  it("acts on every photo like it in the folder when ticked, also from Compare", async () => {
    encounters = [];
    filesReply = {
      total: 3,
      files: [setAside("f1", "/a/one.jpg", 2), setAside("f2", "/a/two.jpg", 2), setAside("f3", "/b/three.jpg")],
      leftOut: noFiles.leftOut,
    };
    renderPage();
    fireEvent.click(await screen.findByRole("checkbox", { name: "All 2 like this in the folder" }));
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "compare stub" }));
    expect(screen.getByRole("heading", { name: "three.jpg" })).toBeTruthy();
    await act(async () => void vi.advanceTimersByTime(8000));
    expect(post).toHaveBeenCalledWith("/library/set-aside/import", { ids: ["f1", "f2"], speciesId: "sp-ref" });
  });

  it("when every loaded photo is decided, loads the next ones at once and never says there's nothing", async () => {
    encounters = [];
    filesReply = {
      total: 3,
      files: [setAside("f1", "/a/one.jpg", 2), setAside("f2", "/a/two.jpg", 2)],
      leftOut: noFiles.leftOut,
      ignored: 0,
    };
    const next = { ...filesReply, files: [setAside("f3", "/b/three.jpg")] };
    get.mockImplementation((path: string) =>
      path.includes("after=")
        ? Promise.resolve(next)
        : path.startsWith("/library/set-aside")
          ? Promise.resolve(filesReply)
          : Promise.resolve({ suggestedCount: 0, confirmedCount: 0, encounterCount: 0, encounters: [] }),
    );
    renderPage();
    fireEvent.click(await screen.findByRole("checkbox", { name: "All 2 like this in the folder" }));
    fireEvent.click(screen.getByRole("button", { name: /Eurasian Red Squirrel/ }));
    expect(screen.queryByText("Nothing to review")).toBeNull();
    expect(await screen.findByRole("heading", { name: "three.jpg" })).toBeTruthy();
    expect(get).toHaveBeenCalledWith("/library/set-aside?after=%2Fa%2Ftwo.jpg");
    // Still within Undo: nothing was sent to get there.
    expect(post).not.toHaveBeenCalled();
  });

  it("acts on every photo like it in the folder on the server, the unloaded ones too", async () => {
    encounters = [];
    filesReply = {
      total: 121,
      files: [setAside("f1", "/a/001.jpg", 120), setAside("f2", "/a/002.jpg", 120)],
      leftOut: noFiles.leftOut,
      ignored: 0,
    };
    // The next page: more like them, then one that isn't.
    const next = {
      ...filesReply,
      files: [setAside("f3", "/a/003.jpg", 120), setAside("f9", "/b/other.jpg")],
    };
    get.mockImplementation((path: string) =>
      path.includes("after=")
        ? Promise.resolve(next)
        : path.startsWith("/library/set-aside")
          ? Promise.resolve(filesReply)
          : Promise.resolve({ suggestedCount: 0, confirmedCount: 0, encounterCount: 0, encounters: [] }),
    );
    post.mockResolvedValue({ imported: 0, gone: 0, queued: 120 });
    renderPage();
    fireEvent.click(await screen.findByRole("checkbox", { name: "All 120 like this in the folder" }));
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: /Eurasian Red Squirrel/ }));
    expect(vi.mocked(toast.show).mock.calls.at(-1)![0]).toBe("Imported 120 photos as Eurasian Red Squirrel");
    // The like ones that load later stay out of the queue.
    await act(async () => void vi.advanceTimersByTime(0));
    expect(screen.getByRole("heading", { name: "other.jpg" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /003\.jpg/ })).toBeNull();
    await act(async () => void vi.advanceTimersByTime(8000));
    expect(post).toHaveBeenCalledWith("/library/set-aside/import", { like: "f1", speciesId: "sp-eur" });
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("hides every photo the server acted on, even one whose own species differ", async () => {
    encounters = [];
    filesReply = {
      total: 3,
      files: [
        setAside("f1", "/a/001.jpg", 2),
        // Same server group, but its offered species differ from f1's.
        { ...setAside("f2", "/a/002.jpg", 2), candidates: [squirrels[0]] },
        setAside("f9", "/b/other.jpg"),
      ],
      leftOut: noFiles.leftOut,
      ignored: 0,
    };
    post.mockResolvedValue({ imported: 0, gone: 0, queued: 2 });
    renderPage();
    fireEvent.click(await screen.findByRole("checkbox", { name: "All 2 like this in the folder" }));
    fireEvent.click(screen.getByRole("button", { name: /Eurasian Red Squirrel/ }));
    expect(await screen.findByRole("heading", { name: "other.jpg" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /002\.jpg/ })).toBeNull();
  });

  it("Undo of All like this brings the whole group back, the ones loaded since too", async () => {
    encounters = [];
    filesReply = {
      total: 4,
      files: [setAside("f1", "/a/001.jpg", 3), setAside("f2", "/a/002.jpg", 3)],
      leftOut: noFiles.leftOut,
      ignored: 0,
    };
    const next = { ...filesReply, files: [setAside("f3", "/a/003.jpg", 3), setAside("f4", "/b/four.jpg")] };
    get.mockImplementation((path: string) =>
      path.includes("after=")
        ? Promise.resolve(next)
        : path.startsWith("/library/set-aside")
          ? Promise.resolve(filesReply)
          : Promise.resolve({ suggestedCount: 0, confirmedCount: 0, encounterCount: 0, encounters: [] }),
    );
    renderPage();
    fireEvent.click(await screen.findByRole("checkbox", { name: "All 3 like this in the folder" }));
    fireEvent.click(screen.getByRole("button", { name: /Ignore all 3/ }));
    expect(await screen.findByRole("heading", { name: "four.jpg" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /003\.jpg/ })).toBeNull();
    act(() => lastToastUndo()());
    expect(await screen.findByRole("heading", { name: "001.jpg" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /003\.jpg/ })).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it("sends All like this early when a whole next page is that group, instead of paging through it", async () => {
    encounters = [];
    filesReply = {
      total: 5001,
      files: [setAside("f1", "/a/0001.jpg", 5000), setAside("f2", "/a/0002.jpg", 5000)],
      leftOut: noFiles.leftOut,
      ignored: 0,
    };
    const groupPage = { ...filesReply, files: [setAside("f3", "/a/0003.jpg", 5000)] };
    const otherPage = { ...filesReply, files: [setAside("f9", "/b/other.jpg")] };
    get.mockImplementation((path: string) =>
      path.includes("after=")
        ? Promise.resolve(post.mock.calls.length > 0 ? otherPage : groupPage)
        : path.startsWith("/library/set-aside")
          ? Promise.resolve(filesReply)
          : Promise.resolve({ suggestedCount: 0, confirmedCount: 0, encounterCount: 0, encounters: [] }),
    );
    post.mockResolvedValue({ imported: 0, gone: 0, queued: 5000 });
    renderPage();
    fireEvent.click(await screen.findByRole("checkbox", { name: /like this in the folder/ }));
    fireEvent.click(screen.getByRole("button", { name: /Eurasian Red Squirrel/ }));
    expect(await screen.findByRole("heading", { name: "other.jpg" })).toBeTruthy();
    expect(post).toHaveBeenCalledWith("/library/set-aside/import", { like: "f1", speciesId: "sp-eur" });
    expect(get.mock.calls.filter(([p]) => String(p).includes("after=")).length).toBe(2);
  });

  it("sends a photo decided alone before All like this on its group, so the group can't take it", async () => {
    encounters = [];
    filesReply = {
      total: 10,
      files: [setAside("f1", "/a/1.jpg", 9), setAside("f2", "/a/2.jpg", 9)],
      leftOut: noFiles.leftOut,
      ignored: 0,
    };
    get.mockImplementation((path: string) =>
      path.includes("after=")
        ? Promise.resolve({ ...filesReply, files: [setAside("f3", "/a/3.jpg", 9)] })
        : path.startsWith("/library/set-aside")
          ? Promise.resolve(filesReply)
          : Promise.resolve({ suggestedCount: 0, confirmedCount: 0, encounterCount: 0, encounters: [] }),
    );
    let finishSingle!: () => void;
    post.mockImplementation((_url: string, body: { contentHash?: string }) =>
      body.contentHash ? new Promise((r) => (finishSingle = () => r({ ok: true }))) : Promise.resolve({ ok: true }),
    );
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /^Ignore$/ }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /like this in the folder/ }));
    fireEvent.click(screen.getByRole("button", { name: /Ignore all/ }));
    const sentLike = () => post.mock.calls.some(([, body]) => body.like === "f2");
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith("/library/ignore", { contentHash: "hash-f1" }));
    expect(sentLike()).toBe(false);
    finishSingle();
    await vi.waitFor(() => expect(sentLike()).toBe(true));
  });

  it("leaving the page sends a photo decided alone before All like this on its group", async () => {
    encounters = [];
    filesReply = {
      total: 3,
      files: [setAside("f1", "/a/1.jpg", 3), setAside("f2", "/a/2.jpg", 3), setAside("f3", "/a/3.jpg", 3)],
      leftOut: noFiles.leftOut,
      ignored: 0,
    };
    let finishSingle!: () => void;
    post.mockImplementation((_url: string, body: { contentHash?: string }) =>
      body.contentHash ? new Promise((r) => (finishSingle = () => r({ ok: true }))) : Promise.resolve({ ok: true }),
    );
    const page = renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /^Ignore$/ }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /like this in the folder/ }));
    fireEvent.click(screen.getByRole("button", { name: /Ignore all/ }));
    page.unmount();
    const sentLike = () => post.mock.calls.some(([, body]) => body.like);
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith("/library/ignore", { contentHash: "hash-f1" }));
    expect(sentLike()).toBe(false);
    finishSingle();
    await vi.waitFor(() => expect(sentLike()).toBe(true));
  });

  it("says when the next photos couldn't load, and Retry loads them", async () => {
    encounters = [];
    filesReply = { total: 2, files: [setAside("f1", "/a/one.jpg")], leftOut: noFiles.leftOut, ignored: 0 };
    let fail = true;
    get.mockImplementation((path: string) =>
      path.includes("after=")
        ? fail
          ? Promise.reject(new Error("boom"))
          : Promise.resolve({ ...filesReply, files: [setAside("f2", "/b/two.jpg")] })
        : path.startsWith("/library/set-aside")
          ? Promise.resolve(filesReply)
          : Promise.resolve({ suggestedCount: 0, confirmedCount: 0, encounterCount: 0, encounters: [] }),
    );
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Eurasian Red Squirrel/ }));
    expect(await screen.findByText("Couldn't load the photos waiting for review.")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "two.jpg" })).toBeTruthy();
  });

  it("when the loaded sightings are done but more wait, sends the last decision and loads the next ones", async () => {
    get.mockImplementation((path: string) =>
      path === "/identifications/suggested"
        ? Promise.resolve({
            suggestedCount: 3,
            confirmedCount: 0,
            encounterCount: 3,
            encounters: [encounter("a", "Osprey")],
          })
        : path.startsWith("/library/set-aside")
          ? Promise.resolve(noFiles)
          : Promise.resolve({ suggestions: [] }),
    );
    renderPage();
    expect(await screen.findByText("2 more sightings after these")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Confirm 1 photo" }));
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith("/identifications/confirm", { captureIds: ["cap-a"] }));
    await vi.waitFor(() => expect(get.mock.calls.filter((c) => c[0] === "/identifications/suggested")).toHaveLength(2));
    // Already sent, so Undo says so instead of quietly doing nothing.
    act(() => lastToastUndo()());
    expect(toast.info).toHaveBeenCalledWith("Already saved, too late to undo.");
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("a failed send sends the other pending decisions once before reloading", async () => {
    encounters = [encounter("a", "Osprey"), encounter("b", "Merlin"), encounter("c", "Kestrel")];
    renderPage();
    const first = await screen.findByRole("button", { name: "Confirm 1 photo" });
    vi.useFakeTimers();
    post.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(first);
    await act(async () => void vi.advanceTimersByTime(4000));
    fireEvent.click(screen.getByRole("button", { name: "Confirm 1 photo" }));
    await act(async () => void vi.advanceTimersByTime(4000));
    expect(toast.error).toHaveBeenCalledWith("Couldn't confirm those photos. Try again.");
    const sentB = () => post.mock.calls.filter((c) => c[1].captureIds[0] === "cap-b");
    expect(sentB()).toHaveLength(1);
    const reloads = get.mock.calls
      .map((c, i) => [c[0], get.mock.invocationCallOrder[i]] as const)
      .filter(([path]) => path === "/identifications/suggested");
    expect(reloads).toHaveLength(2);
    expect(post.mock.invocationCallOrder[1]).toBeLessThan(reloads[1][1]);
    await act(async () => void vi.advanceTimersByTime(8000));
    expect(sentB()).toHaveLength(1);
  });

  it("sends what's waiting for Undo when the page is closed or reloaded", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Confirm 1 photo" }));
    expect(post).not.toHaveBeenCalled();
    act(() => void window.dispatchEvent(new Event("pagehide")));
    expect(post).toHaveBeenCalledWith("/identifications/confirm", { captureIds: ["cap-a"] }, { keepalive: true });
  });
});

describe("ReviewPage with nothing to review", () => {
  it("leads to the Collection in Wildlife, and to the Library in Beaver's All view, which has no Collection", async () => {
    encounters = [];
    renderPage();
    expect(await screen.findByRole("button", { name: "Go to Collection" })).toBeTruthy();
    cleanup();
    modes = ["wildlife", "general"];
    view = "all";
    renderPage();
    expect(await screen.findByRole("button", { name: "Go to Library" })).toBeTruthy();
  });
});
