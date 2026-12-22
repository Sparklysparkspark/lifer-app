// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ToastProvider } from "../../components/ToastProvider";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: {
    get: (...a: unknown[]) => get(...a),
    post: (...a: unknown[]) => post(...a),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));
// The catalogue read's status, per test.
const polls = vi.hoisted(() => ({
  preview: null as unknown,
  start: null as unknown as ReturnType<typeof vi.fn>,
  onFinish: null as ((s: unknown) => void) | null,
}));
vi.mock("../../hooks/useJobPoll", () => ({
  useJobPoll: (url: string, opts?: { onFinish?: (s: unknown) => void }) => {
    if (url === "/lightroom/preview") polls.onFinish = opts?.onFinish ?? null;
    return { status: url === "/lightroom/preview" ? polls.preview : null, start: polls.start };
  },
}));
const dialog = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => dialog);
vi.mock("../../lib/pickFolderNative", () => ({ pickFolderNative: vi.fn().mockResolvedValue("/Users/me/Lifer Test") }));

const { default: LightroomImport } = await import("./LightroomImport");
const { resetAccountCaches } = await import("../../lib/resource");

function mode(deploymentMode: "desktop" | "server") {
  get.mockImplementation((path: string) =>
    path === "/settings"
      ? Promise.resolve({ deploymentMode, dataDir: "/data", libraryRoots: [] })
      : Promise.resolve({ last: null }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  polls.preview = null;
  polls.start = vi.fn().mockResolvedValue(true);
  dialog.open.mockResolvedValue("/c/Cat.lrcat");
  resetAccountCaches();
});

const GROUPS = ["ratings", "flags", "keywords", "locations", "albums", "smartAlbums"].map((group) => ({
  group,
  total: 0,
  willChange: 0,
  conflicts: 0,
  samples: [],
}));
// A finished read of a catalogue of 3 photos none of which are in Lifer, with `over` changed.
const previewOf = (over: object) => ({
  running: false,
  result: {
    path: "/c/Cat.lrcat",
    preview: {
      total: 3,
      matched: 0,
      inBoth: { total: 0, same: 0, copy: 0, offline: 0, unsure: 0, double: 0, kept: 0, lists: {} },
      notInLifer: 3,
      addFolders: ["/photos"],
      offlineFolders: [],
      noWildlife: 0,
      needSpecies: 0,
      needSpeciesFolders: [],
      groups: GROUPS,
      unmapped: [],
      leftOut: { labels: 0, captions: 0 },
      holds: { folders: 2, ratings: 2, flags: 1, keywords: 1, locations: 0, albums: 1 },
      ...over,
    },
  },
});

describe("LightroomImport", () => {
  it("says a server can't read a catalogue", async () => {
    mode("server");
    render(
      <MemoryRouter>
        <ToastProvider>
          <LightroomImport />
        </ToastProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByText(/only available in the desktop app/)).toBeTruthy();
  });

  it("offers to choose a catalogue on the desktop, with no preview yet", async () => {
    mode("desktop");
    render(
      <MemoryRouter>
        <ToastProvider>
          <LightroomImport />
        </ToastProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole("button", { name: "Choose catalogue" })).toBeTruthy();
    expect(screen.queryByText("What to bring over")).toBeNull();
  });

  it("with none of the catalogue in Lifer, sums up its marks and imports everything in one go", async () => {
    mode("desktop");
    polls.preview = previewOf({});
    // The filing check stays pending; the import starts.
    post.mockImplementation((url: string) =>
      url === "/lightroom/import-all" ? Promise.resolve({ ok: true }) : new Promise(() => {}),
    );
    render(
      <MemoryRouter>
        <ToastProvider>
          <LightroomImport />
        </ToastProvider>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Choose catalogue" }));
    expect(await screen.findByText("3 photos in 2 folders")).toBeTruthy();
    expect(screen.getByText("2 rated, 1 flagged, 1 with keywords, 1 collection")).toBeTruthy();
    // No page of switches that can't do anything.
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Import 3 photos" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/lightroom/import-all", { path: "/c/Cat.lrcat", folders: ["/photos"] }),
    );
  });

  it("saves a changed folder choice like Review and Settings do, with Undo", async () => {
    mode("desktop");
    polls.preview = previewOf({});
    // The filing check stays pending.
    post.mockImplementation((url: string) =>
      url === "/lightroom/tree"
        ? Promise.resolve({
            folders: [{ path: "/photos/", parent: null, name: "photos", count: 3, total: 3 }],
            collections: [],
            smartCollections: 0,
            scope: null,
          })
        : url === "/lightroom/scope"
          ? Promise.resolve({ unignored: [], ignored: [] })
          : new Promise(() => {}),
    );
    render(
      <MemoryRouter>
        <ToastProvider>
          <LightroomImport />
        </ToastProvider>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Choose catalogue" }));
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /^photos/ }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/lightroom/scope", {
        path: "/c/Cat.lrcat",
        scope: { folders: ["/photos/"], subfolders: true, collections: [] },
      }),
    );
    expect(await screen.findByText("Saved the Lightroom folders")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("reads again on Undo once the read that was running at the save has finished", async () => {
    mode("desktop");
    polls.preview = previewOf({});
    const pond = { folders: ["/photos/"], subfolders: true, collections: [] };
    post.mockImplementation((url: string, body: { path?: string }) =>
      url === "/lightroom/tree"
        ? Promise.resolve({
            folders: [{ path: "/photos/", parent: null, name: "photos", count: 3, total: 3 }],
            collections: [],
            smartCollections: 0,
            scope: body.path === "/c/Cat.lrcat" ? pond : null,
          })
        : url === "/lightroom/scope"
          ? Promise.resolve({ unignored: [], ignored: [] })
          : new Promise(() => {}),
    );
    // A fresh element each time, so a rerender reads the new poll status.
    const view = () => (
      <MemoryRouter>
        <ToastProvider>
          <LightroomImport />
        </ToastProvider>
      </MemoryRouter>
    );
    const { rerender } = render(view());
    fireEvent.click(await screen.findByRole("button", { name: "Choose catalogue" }));
    // The remembered scope, "1 folder", shows once the tree is in.
    await waitFor(() => expect(screen.queryAllByText("Whole catalogue")).toEqual([]));
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    fireEvent.click(await screen.findByRole("button", { name: "Clear" }));
    // A read starts before the save lands: the save waits for it, then reads again.
    polls.preview = { running: true };
    rerender(view());
    polls.start.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByText("Saved the Lightroom folders");
    expect(polls.start).not.toHaveBeenCalled();
    polls.onFinish!(previewOf({}));
    expect(polls.start).toHaveBeenCalledWith("/lightroom/preview", { path: "/c/Cat.lrcat" });
    // That read is over by the time of Undo: Undo reads again at once.
    polls.preview = previewOf({});
    rerender(view());
    polls.start.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(polls.start).toHaveBeenCalledWith("/lightroom/preview", { path: "/c/Cat.lrcat" }));
  });

  it("reads again after a save made mid-read, and an Undo after another catalogue opened leaves that one be", async () => {
    mode("desktop");
    polls.preview = previewOf({});
    const pond = { folders: ["/photos/"], subfolders: true, collections: [] };
    post.mockImplementation((url: string, body: { path?: string }) =>
      url === "/lightroom/tree"
        ? Promise.resolve({
            folders: [{ path: "/photos/", parent: null, name: "photos", count: 3, total: 3 }],
            collections: [],
            smartCollections: 0,
            scope: body.path === "/c/Cat.lrcat" ? pond : null,
          })
        : url === "/lightroom/scope"
          ? Promise.resolve({ unignored: [], ignored: [] })
          : new Promise(() => {}),
    );
    // A fresh element each time, so a rerender reads the new poll status.
    const view = () => (
      <MemoryRouter>
        <ToastProvider>
          <LightroomImport />
        </ToastProvider>
      </MemoryRouter>
    );
    const { rerender } = render(view());
    fireEvent.click(await screen.findByRole("button", { name: "Choose catalogue" }));
    // The remembered scope, "1 folder", shows once the tree is in.
    await waitFor(() => expect(screen.queryAllByText("Whole catalogue")).toEqual([]));
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    fireEvent.click(await screen.findByRole("button", { name: "Clear" }));
    // A read starts before the save lands: the save waits for it, then reads again.
    polls.preview = { running: true };
    rerender(view());
    polls.start.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByText("Saved the Lightroom folders");
    expect(polls.start).not.toHaveBeenCalled();
    polls.onFinish!(previewOf({}));
    expect(polls.start).toHaveBeenCalledWith("/lightroom/preview", { path: "/c/Cat.lrcat" });
    // Another catalogue opens; Undo of the first one's save doesn't touch it.
    polls.preview = previewOf({});
    rerender(view());
    dialog.open.mockResolvedValue("/c/Other.lrcat");
    fireEvent.click(screen.getByRole("button", { name: "Choose another" }));
    await waitFor(() => expect(polls.start).toHaveBeenCalledWith("/lightroom/preview", { path: "/c/Other.lrcat" }));
    await screen.findByText("Whole catalogue");
    polls.start.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/lightroom/scope", { path: "/c/Cat.lrcat", scope: pond, review: false }),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(polls.start).not.toHaveBeenCalled();
    expect(screen.getByText("Whole catalogue")).toBeTruthy();
  });

  it("offers to find a folder that isn't where the catalogue says, and reads the catalogue again", async () => {
    mode("desktop");
    polls.preview = previewOf({ addFolders: ["E:/Lifer Test"], offlineFolders: ["E:/Lifer Test"] });
    post.mockResolvedValue({ ok: true });
    render(
      <MemoryRouter>
        <ToastProvider>
          <LightroomImport />
        </ToastProvider>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Choose catalogue" }));
    expect(await screen.findByText("Lifer can't find 1 folder")).toBeTruthy();
    expect(screen.getByText(/Choose where Lifer Test is now/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Find folder…" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/lightroom/moved-folder", {
        path: "/c/Cat.lrcat",
        from: "E:/Lifer Test",
        to: "/Users/me/Lifer Test",
      }),
    );
  });

  it("after a reload mid-import, shows the catalogue it's importing and why it can't be changed yet", async () => {
    mode("desktop");
    const settings = get.getMockImplementation()!;
    get.mockImplementation((url: string) =>
      url === "/lightroom/import-all" ? Promise.resolve({ waiting: true, path: "/c/Cat.lrcat" }) : settings(url),
    );
    post.mockImplementation(() => new Promise(() => {}));
    render(
      <MemoryRouter>
        <ToastProvider>
          <LightroomImport />
        </ToastProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByText("Cat.lrcat")).toBeTruthy();
    expect(screen.getByText(/^Importing\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose another" }).hasAttribute("disabled")).toBe(true);
  });

  it("undoes the chosen catalogue's imports only", async () => {
    mode("desktop");
    const settings = get.getMockImplementation()!;
    get.mockImplementation((url: string) =>
      url === "/lightroom/undo?path=%2Fc%2FCat.lrcat"
        ? Promise.resolve({ last: { photos: 2, albums: 0 } })
        : settings(url),
    );
    post.mockResolvedValue({ ok: true });
    render(
      <MemoryRouter>
        <ToastProvider>
          <LightroomImport />
        </ToastProvider>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Choose catalogue" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo import" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/lightroom/undo", { path: "/c/Cat.lrcat" }));
  });

  it("points out photos waiting for a species and opens their folders on the Import page to match", async () => {
    mode("desktop");
    polls.preview = previewOf({ notInLifer: 1, needSpecies: 2, needSpeciesFolders: ["/gone", "/photos/pond"] });
    // The Import page's region, so its suggestions work for photos with no GPS.
    localStorage.setItem("lifer:lastRegionId", "r-ca");
    // The filing check stays pending.
    // A folder on a drive that isn't connected is skipped.
    post.mockImplementation((url: string, body: { path?: string }) =>
      url !== "/imports/jobs/folder"
        ? new Promise(() => {})
        : body.path === "/gone"
          ? Promise.reject(new Error("That folder isn't there any more"))
          : Promise.resolve({ id: "job-1" }),
    );
    render(
      <MemoryRouter>
        <ToastProvider>
          <LightroomImport />
        </ToastProvider>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Choose catalogue" }));
    expect(await screen.findByText("2 photos need a species")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Match species" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/imports/jobs/folder", {
        path: "/photos/pond",
        regionId: "r-ca",
        scope: "import",
      }),
    );
  });
});
