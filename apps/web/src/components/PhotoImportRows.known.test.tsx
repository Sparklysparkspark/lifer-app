// @vitest-environment jsdom
// Importing a folder again: known files never become rows, and what the user leaves out is remembered.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { ToastContext, type ToastApi } from "../hooks/useToast";
import { ConfirmContext } from "../hooks/useConfirm";
import { quickHash } from "../lib/knownFiles";
import { resetAccountCaches } from "../lib/resource";
import PhotoImportRows from "./PhotoImportRows";
import { describeWildlife } from "../i18n/testModes";

const get = vi.fn();
const post = vi.fn();
const del = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: {
    get: (...a: unknown[]) => get(...a),
    post: (...a: unknown[]) => post(...a),
    put: vi.fn(),
    patch: vi.fn(),
    delete: (...a: unknown[]) => del(...a),
  },
}));
const mode = vi.hoisted(() => ({ value: "server" }));
vi.mock("../hooks/useDeploymentMode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hooks/useDeploymentMode")>()),
  useDeploymentMode: () => mode.value,
}));
vi.mock("../hooks/useJobPoll", () => ({ useJobPoll: () => ({ status: null }) }));
vi.mock("../lib/tusUpload", () => ({ uploadFile: vi.fn(async () => "up-1"), discardUpload: vi.fn() }));
// The desktop's folder dialog, which can return several folders.
const pickedFolders = vi.hoisted(() => ({ value: undefined as string[] | null | undefined }));
vi.mock("../lib/pickFolderNative", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/pickFolderNative")>()),
  pickFoldersNative: async () => pickedFolders.value,
}));
vi.mock("../lib/localInference", () => ({
  computeClientVectors: vi.fn(async () => null),
  recordServerMatching: vi.fn(),
  shouldMatchLocally: () => false,
  prepareLocalInference: () => {},
  useLocalInferenceReady: () => false,
}));

const confirm = vi.fn(async () => true);
const toast: ToastApi = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
const heron = {
  id: "sp-heron",
  scientific_name: "Ardea herodias",
  common_name: "Great Blue Heron",
  score: 0.6,
  matchPercent: 60,
};
const jpeg = (name: string) => new File([`bytes of ${name}`], name, { type: "image/jpeg" });

let knownPrints = new Set<string>();

beforeEach(() => {
  resetAccountCaches();
  localStorage.clear();
  vi.clearAllMocks();
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  knownPrints = new Set();
  mode.value = "server";
  pickedFolders.value = undefined;
  get.mockImplementation((path: string) =>
    path === "/settings"
      ? Promise.resolve({ deploymentMode: "server", dataDir: "/data", libraryRoots: [] })
      : Promise.reject(new Error(`unexpected GET ${path}`)),
  );
  post.mockImplementation((path: string, body: { fingerprints?: string[] }) => {
    if (path === "/uploads/known")
      return Promise.resolve({
        known: body
          .fingerprints!.filter((f) => knownPrints.has(f))
          .map((fingerprint) => ({ fingerprint, status: "imported", reason: null })),
      });
    if (path === "/uploads/inspect")
      return Promise.resolve({ possibleDuplicate: null, suggestions: [heron], previewDataUrl: null });
    if (path === "/uploads") return Promise.resolve({ captureId: "cap-1" });
    if (path === "/uploads/skipped") return Promise.resolve({ ok: true });
    if (path === "/trips/matching") return Promise.resolve({ trips: [] });
    return Promise.reject(new Error(`unexpected POST ${path}`));
  });
});

function renderRows() {
  const { container } = render(
    <MemoryRouter>
      <ConfirmContext.Provider value={confirm}>
        <ToastContext.Provider value={toast}>
          <PhotoImportRows />
        </ToastContext.Provider>
      </ConfirmContext.Provider>
    </MemoryRouter>,
  );
  return container.querySelector<HTMLInputElement>('input[type="file"][accept]')!;
}

// A desktop folder, imported from before, holding old.jpg (already in Lifer) and new.jpg.
function desktopFolder(extra: (path: string, body: unknown) => Promise<unknown> | undefined = () => undefined) {
  mode.value = "desktop";
  const folder = "/Users/me/Pictures/Tofino";
  // Import jobs on the local API: each folder read is one, listing its files with their checks.
  const jobs: Array<{ id: string; path: string }> = [];
  const check = { possibleDuplicate: null, suggestions: [heron], region: null };
  const files = (at: string) => [
    {
      idx: 0,
      path: `${at}/old.jpg`,
      name: "old.jpg",
      size: 3,
      mtimeMs: 1,
      fingerprint: "a".repeat(40),
      status: "imported",
      match: null,
      edited: false,
      wanted: false,
      quick: null,
      result: null,
    },
    {
      idx: 1,
      path: `${at}/new.jpg`,
      name: "new.jpg",
      size: 3,
      mtimeMs: 2,
      fingerprint: "b".repeat(40),
      status: "new",
      match: null,
      edited: true,
      wanted: true,
      quick: check,
      result: check,
    },
  ];
  get.mockImplementation((path: string) => {
    if (path === "/imports/jobs")
      return Promise.resolve({
        jobs: jobs.map((j) => ({
          id: j.id,
          kind: "folder",
          paths: [j.path],
          state: "done",
          found: 2,
          processed: 1,
          total: 1,
          error: null,
          scope: "import",
        })),
      });
    const listed = /^\/imports\/jobs\/([^/]+)\/files\?after=(\d+)$/.exec(path);
    if (listed) {
      const job = jobs.find((j) => j.id === listed[1])!;
      return Promise.resolve({ files: listed[2] === "0" ? files(job.path) : [], version: "9", more: false });
    }
    return path === "/uploads/source-folders"
      ? Promise.resolve({ folders: [{ path: folder, lastImportedAt: "2026-11-01T00:00:00Z", photoCount: 1 }] })
      : path === "/settings"
        ? Promise.resolve({ deploymentMode: "desktop", dataDir: "/data", libraryRoots: [] })
        : Promise.reject(new Error(`unexpected GET ${path}`));
  });
  const base = post.getMockImplementation()!;
  post.mockImplementation((path: string, body: unknown) => {
    if (path === "/uploads/source-folders/new-count") return Promise.resolve({ available: true, newCount: 1 });
    if (path === "/imports/jobs/folder") {
      const at = (body as { path: string }).path;
      if (at.startsWith("/Volumes/")) return Promise.reject(new Error("ENOENT"));
      jobs.push({ id: `job-${jobs.length + 1}`, path: at });
      return Promise.resolve({ id: jobs.at(-1)!.id });
    }
    if (path === "/imports/jobs/focus" || /^\/imports\/jobs\/.+\/forget$/.test(path))
      return Promise.resolve({ ok: true });
    // The local API copies a folder's file for matching and import; the page never reads it.
    if (path === "/uploads/source-folders/stage") {
      staged.push((body as { path: string }).path);
      return Promise.resolve({ uploadId: "up-1" });
    }
    return extra(path, body) ?? base(path, body);
  });
  const staged: string[] = [];
  const fetched: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      fetched.push(url);
      return new Response("jpeg");
    }),
  );
  return { folder, staged, fetched };
}

describeWildlife("PhotoImportRows, picking a folder again", () => {
  it("skips known files before upload, with one summary line and Import anyway", async () => {
    const files = ["old1.jpg", "old2.jpg", "new.jpg"].map(jpeg);
    knownPrints = new Set([await quickHash(files[0]), await quickHash(files[1])]);
    const input = renderRows();
    fireEvent.change(input, { target: { files } });

    expect(await screen.findByText("new.jpg")).toBeTruthy();
    expect(screen.getByText("2 of 3 files are already in Lifer, 1 is new")).toBeTruthy();
    expect(screen.queryByText("old1.jpg")).toBeNull();
    // Full checks: each photo also gets a quick one first.
    const fullChecks = () =>
      post.mock.calls.filter((c) => c[0] === "/uploads/inspect" && (c[1] as FormData).get("stage") !== "quick");
    await waitFor(() => expect(fullChecks()).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "Show them" }));
    const list = screen.getByText("old1.jpg").closest("[data-known-row]") as HTMLElement;
    fireEvent.click(within(list).getByRole("button", { name: "Import anyway" }));
    await waitFor(() => expect(fullChecks()).toHaveLength(2));
    expect(screen.getByText("1 of 3 files is already in Lifer, 2 are new")).toBeTruthy();
  });

  it("remembers a removed photo once the import starts", async () => {
    const files = [jpeg("keep.jpg"), jpeg("blurry.jpg")];
    const input = renderRows();
    fireEvent.change(input, { target: { files } });
    const blurry = (await screen.findByText("blurry.jpg")).closest("[data-import-row]") as HTMLElement;
    fireEvent.click(within(blurry).getByRole("button", { name: "Remove" }));
    fireEvent.click(await screen.findByRole("button", { name: /Great Blue Heron.*match/ }));
    fireEvent.click(screen.getByRole("button", { name: "Import 1 photo" }));

    await waitFor(() => expect(post.mock.calls.some((c) => c[0] === "/uploads/skipped")).toBe(true));
    const body = post.mock.calls.find((c) => c[0] === "/uploads/skipped")![1];
    expect(body).toEqual({
      files: [{ fingerprint: await quickHash(files[1]), name: "blurry.jpg", size: files[1].size, reason: "removed" }],
    });
  });

  it("imports a recent folder's new photos in one click (desktop)", async () => {
    const { folder, staged, fetched } = desktopFolder();
    renderRows();
    const chip = await screen.findByRole("button", { name: "Import new photos from Tofino" });
    await waitFor(() => expect(chip.textContent).toContain("1 new photo"));
    expect(post.mock.calls.some((c) => c[0] === "/uploads/source-folders/scan")).toBe(false);

    fireEvent.click(chip);
    expect(await screen.findByText("new.jpg")).toBeTruthy();
    // An import job on the local API reads and checks it: nothing is read, copied or checked here.
    expect(post.mock.calls.find((c) => c[0] === "/imports/jobs/folder")![1]).toMatchObject({ path: folder });
    expect(await screen.findByRole("button", { name: /Great Blue Heron.*match/ })).toBeTruthy();
    expect(staged).toEqual([]);
    expect(fetched).toEqual([]);
    expect(post.mock.calls.some((c) => c[0] === "/uploads/inspect")).toBe(false);
    expect(screen.getByText("1 of 2 files is already in Lifer, 1 is new")).toBeTruthy();
    expect(screen.getByText("1 looks like an edited copy of a photo you imported")).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it("offers to keep how a picked folder is organized while filing is still the default", async () => {
    const { folder } = desktopFolder((path) =>
      path === "/settings/filing-rules/detect"
        ? Promise.resolve({
            scanned: 40,
            complete: true,
            kinds: [
              {
                kind: "edit",
                verdict: "organized",
                files: 40,
                coverage: 1,
                since: null,
                levels: ["group", "species"],
                examples: [`${folder}/Birds/Osprey/IMG_1.jpg`],
                root: folder,
                driveLabel: null,
                rule: {
                  layout: ["group", "species"],
                  topFolder: null,
                  subfolder: false,
                  volumeIds: [],
                  multiDrive: "fill",
                  keepFreeGb: 20,
                  folder,
                },
              },
            ],
          })
        : undefined,
    );
    const answered = get.getMockImplementation()!;
    get.mockImplementation((path: string) =>
      path === "/settings"
        ? Promise.resolve({
            deploymentMode: "desktop",
            dataDir: "/data",
            libraryRoots: [],
            filingRules: {
              edit: {
                layout: ["group", "species"],
                topFolder: null,
                subfolder: true,
                volumeIds: [],
                multiDrive: "fill",
                keepFreeGb: 20,
                folder: null,
              },
            },
          })
        : answered(path),
    );
    renderRows();
    fireEvent.click(await screen.findByRole("button", { name: "Import new photos from Tofino" }));
    expect(await screen.findByRole("region", { name: "Keep how this folder is organized?" })).toBeTruthy();
    expect(screen.getByText(/Looks like you file/).textContent).toBe(
      "Looks like you file edits by group and species in Pictures \u203a Tofino.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Keep how this folder is organized?" })).toBeNull(),
    );
    vi.unstubAllGlobals();
  });

  it("offers Move photos only on the desktop, off by default", async () => {
    renderRows();
    expect(screen.queryByRole("switch", { name: "Move photos into my library" })).toBeNull();
  });

  it("with Move on, moves each imported file and clears the ones already in Lifer in one pass", async () => {
    const { folder } = desktopFolder((path) => {
      if (path === "/uploads")
        return Promise.resolve({ captureId: "cap-1", sourceMove: { moved: true, reason: null, sidecars: 2 } });
      if (path === "/uploads/source-folders/clear")
        return Promise.resolve({
          cleared: 1,
          sidecars: 1,
          trashed: [`${folder}/old.jpg`, `${folder}/old.xmp`],
          kept: [],
        });
      return undefined;
    });
    renderRows();
    const move = screen.getByRole("switch", { name: "Move photos into my library" });
    expect(move.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(move);
    expect(localStorage.getItem("lifer:import.moveOriginals")).toBe("1");

    fireEvent.click(await screen.findByRole("button", { name: "Import new photos from Tofino" }));
    fireEvent.click(await screen.findByRole("button", { name: /Great Blue Heron.*match/ }));
    fireEvent.click(screen.getByRole("button", { name: "Import 1 photo" }));

    await waitFor(() => expect(toast.show).toHaveBeenCalled());
    const upload = post.mock.calls.find((c) => c[0] === "/uploads")!;
    expect((upload[1] as FormData).get("moveSourcePath")).toBe(`${folder}/new.jpg`);
    expect(post.mock.calls.find((c) => c[0] === "/uploads/source-folders/clear")![1]).toEqual({
      paths: [`${folder}/old.jpg`],
    });
    expect(vi.mocked(toast.show).mock.calls[0][0]).toBe(
      "1 photo filed under 1 species. Moved 1 photo and 2 sidecar files into your library. Moved 1 already in Lifer to the Trash, with 1 sidecar file.",
    );
  });

  it("keeps a pick-first folder's job while its photos wait to be picked, so a reload finds them", async () => {
    localStorage.setItem("lifer:import.pickFirst", "1");
    desktopFolder();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const base = get.getMockImplementation()!;
    type Listed = { jobs?: Array<{ total: number }>; files?: Array<{ wanted: boolean }> };
    get.mockImplementation(async (path: string) => {
      const res = (await base(path)) as Listed;
      // Nothing for the job to check: the grid picks first.
      res.jobs = res.jobs?.map((j) => ({ ...j, total: 0 }));
      res.files = res.files?.map((f) => ({ ...f, wanted: false, quick: null, result: null }));
      return res;
    });
    renderRows();
    fireEvent.click(await screen.findByRole("button", { name: "Import new photos from Tofino" }));
    expect(await screen.findByText("new.jpg")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(del).not.toHaveBeenCalled();

    const grid = screen.getByRole("region", { name: "Photos to pick from" });
    fireEvent.click(within(grid).getByRole("button", { name: "Clear" }));
    await waitFor(() =>
      expect(post.mock.calls.find((c) => /\/forget$/.test(c[0] as string))?.[1]).toEqual({ idx: [1] }),
    );
    vi.unstubAllGlobals();
  });

  it("leaves a folder's photo in its job until imported: a visit mid-upload skips it, and takes it back if it fails", async () => {
    let fail: (err: Error) => void = () => {};
    desktopFolder((path) =>
      path === "/uploads"
        ? post.mock.calls.filter((c) => c[0] === "/uploads").length === 1
          ? new Promise((_, reject) => (fail = reject))
          : Promise.resolve({ captureId: "cap-1" })
        : undefined,
    );
    const listings = () => get.mock.calls.filter((c) => /\/files\?after=0$/.test(c[0] as string)).length;
    const forgets = () => post.mock.calls.filter((c) => /\/forget$/.test(c[0] as string));
    renderRows();
    fireEvent.click(await screen.findByRole("button", { name: "Import new photos from Tofino" }));
    fireEvent.click(await screen.findByRole("button", { name: /Great Blue Heron.*match/ }));
    fireEvent.click(screen.getByRole("button", { name: "Import 1 photo" }));
    await waitFor(() => expect(post.mock.calls.some((c) => c[0] === "/uploads")).toBe(true));
    // Still in its job while it uploads, so a reload or quit lists it again.
    expect(forgets()).toEqual([]);

    // Back on the page mid-upload: not listed twice.
    cleanup();
    renderRows();
    await waitFor(() => expect(listings()).toBe(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("new.jpg")).toBeNull();

    // It fails: this visit takes it back, ready to import again.
    fail(new Error("Network down"));
    expect(await screen.findByText("new.jpg")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: /Great Blue Heron.*match/ }));
    fireEvent.click(screen.getByRole("button", { name: "Import 1 photo" }));
    await waitFor(() => expect(forgets().map((c) => c[1])).toEqual([{ idx: [1] }]));
    expect(post.mock.calls.filter((c) => c[0] === "/uploads")).toHaveLength(2);
  });

  it("counts as stayed only the originals the server chose to leave, not ones it never tried to move", async () => {
    localStorage.setItem("lifer:import.moveOriginals", "1");
    desktopFolder((path) =>
      path === "/uploads"
        ? Promise.resolve({ captureId: "cap-1" })
        : path === "/uploads/source-folders/clear"
          ? Promise.resolve({ cleared: 0, sidecars: 0, trashed: [], kept: [] })
          : undefined,
    );
    renderRows();
    fireEvent.click(await screen.findByRole("button", { name: "Import new photos from Tofino" }));
    fireEvent.click(await screen.findByRole("button", { name: /Great Blue Heron.*match/ }));
    fireEvent.click(screen.getByRole("button", { name: "Import 1 photo" }));
    await waitFor(() => expect(toast.show).toHaveBeenCalled());
    expect(vi.mocked(toast.show).mock.calls[0][0]).toBe("1 photo filed under 1 species");
  });

  it("says in plain words why an original stayed, and counts it", async () => {
    localStorage.setItem("lifer:import.moveOriginals", "1");
    desktopFolder((path) =>
      path === "/uploads"
        ? Promise.resolve({ captureId: "cap-1", sourceMove: { moved: false, reason: "no_library_copy", sidecars: 0 } })
        : path === "/uploads/source-folders/clear"
          ? Promise.resolve({ cleared: 0, sidecars: 0, trashed: [], kept: [] })
          : undefined,
    );
    renderRows();
    fireEvent.click(await screen.findByRole("button", { name: "Import new photos from Tofino" }));
    fireEvent.click(await screen.findByRole("button", { name: /Great Blue Heron.*match/ }));
    fireEvent.click(screen.getByRole("button", { name: "Import 1 photo" }));
    expect(
      await screen.findByText(
        "Imported The original stays where it is: Lifer couldn't confirm its copy in your library.",
      ),
    ).toBeTruthy();
    // One file: the summary gives its reason, since the row may be gone by the time it's read.
    expect(vi.mocked(toast.show).mock.calls[0][0]).toBe(
      "1 photo filed under 1 species. The original stays where it is: Lifer couldn't confirm its copy in your library.",
    );
  });

  it("moves a file picked in the desktop's own dialog, sending where it is", async () => {
    localStorage.setItem("lifer:import.moveOriginals", "1");
    const picked = "/Volumes/EOS_DIGITAL/DCIM/100EOSR5/6F9A9774.jpg";
    const invoke = vi.fn(async () => [{ path: picked, mtimeMs: 1_700_000_000_000 }]);
    (window as unknown as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
    const { staged, fetched } = desktopFolder((path) =>
      path === "/uploads"
        ? Promise.resolve({ captureId: "cap-1", sourceMove: { moved: true, reason: null, sidecars: 0 } })
        : path === "/uploads/source-folders/clear"
          ? Promise.resolve({ cleared: 0, sidecars: 0, trashed: [], kept: [] })
          : undefined,
    );
    renderRows();
    fireEvent.click(screen.getByRole("button", { name: "Choose files" }));
    expect(await screen.findByText("6F9A9774.jpg")).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith("pick_import_files");
    await waitFor(() => expect(staged).toEqual([picked]));
    expect(fetched).toEqual([]);
    fireEvent.click(await screen.findByRole("button", { name: /Great Blue Heron.*match/ }));
    fireEvent.click(screen.getByRole("button", { name: "Import 1 photo" }));
    await waitFor(() => expect(toast.show).toHaveBeenCalled());
    const upload = post.mock.calls.find((c) => c[0] === "/uploads")!;
    expect((upload[1] as FormData).get("moveSourcePath")).toBe(picked);
    expect(vi.mocked(toast.show).mock.calls[0][0]).toBe(
      "1 photo filed under 1 species. Moved 1 photo into your library.",
    );
    delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
    vi.unstubAllGlobals();
  });

  it("says a dragged-in file can't be moved, rather than nothing", async () => {
    localStorage.setItem("lifer:import.moveOriginals", "1");
    desktopFolder((path) =>
      path === "/uploads/source-folders/clear"
        ? Promise.resolve({ cleared: 0, sidecars: 0, trashed: [], kept: [] })
        : undefined,
    );
    const input = renderRows();
    fireEvent.change(input, { target: { files: [jpeg("6F9A9774.jpg")] } });
    fireEvent.click(await screen.findByRole("button", { name: /Great Blue Heron.*match/ }));
    fireEvent.click(screen.getByRole("button", { name: "Import 1 photo" }));
    await waitFor(() => expect(toast.show).toHaveBeenCalled());
    expect((post.mock.calls.find((c) => c[0] === "/uploads")![1] as FormData).get("moveSourcePath")).toBeNull();
    expect(vi.mocked(toast.show).mock.calls[0][0]).toBe(
      "1 photo filed under 1 species. The original stays where it is: Lifer can only move files picked with Choose files or Choose a folder, not dragged in.",
    );
    vi.unstubAllGlobals();
  });

  it("clears out the files already in Lifer at once, the toast saying how many", async () => {
    const { folder } = desktopFolder((path) =>
      path === "/uploads/source-folders/clear"
        ? Promise.resolve({ cleared: 1, sidecars: 1, trashed: [`${folder}/old.jpg`, `${folder}/old.xmp`], kept: [] })
        : undefined,
    );
    renderRows();
    fireEvent.click(await screen.findByRole("button", { name: "Import new photos from Tofino" }));
    fireEvent.click(await screen.findByRole("button", { name: "Move the ones already in Lifer to the Trash" }));
    // The Trash keeps them, so there's no question first (ux-rules F7).
    await waitFor(() =>
      expect(toast.show).toHaveBeenCalledWith(
        "Moved 1 file and 1 sidecar file to the Trash. It's still there if you need it.",
        expect.anything(),
      ),
    );
    expect(screen.queryByText(/already in Lifer, /)).toBeNull();
  });

  it("reads several picked folders at once, a nested one once, skipping one that's gone", async () => {
    // Every folder lists the same; only which ones were read matters here. The drive's is gone.
    const { folder } = desktopFolder();
    pickedFolders.value = [folder, `${folder}/Day 2`, "/Volumes/Unplugged/Birds"];
    renderRows();
    fireEvent.click(screen.getByRole("button", { name: "Choose a folder" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Skipped Birds: couldn't read it. Check that its drive is connected."),
    );
    const read = post.mock.calls
      .filter((c) => c[0] === "/imports/jobs/folder")
      .map((c) => (c[1] as { path: string }).path);
    expect(read).toEqual([folder, "/Volumes/Unplugged/Birds"]);
    expect(await screen.findByText("new.jpg")).toBeTruthy();
    vi.unstubAllGlobals();
  });
});
