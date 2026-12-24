// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.fn();
const get = vi.fn();
vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
}));
const start = vi.fn(async () => true);
const status = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("../../hooks/useJobPoll", () => ({
  useJobPoll: () => ({ status: status.value, start, cancel: vi.fn(), starting: false, cancelling: false }),
}));
vi.mock("../../hooks/useStorageVolumes", () => ({ useStorageVolumes: () => ({ volumes: [] }) }));
vi.mock("../../hooks/useDeploymentMode", () => ({
  useServerInfo: () => ({ deploymentMode: "desktop", libraryRoots: [] }),
}));
vi.mock("./SetAsideReview", () => ({ default: () => null, OPEN_LEFT_OUT: "openLeftOut" }));
vi.mock("../../lib/pickFolderNative", () => ({ pickFoldersNative: async () => ["/Volumes/NAS/2024 Animals"] }));

const { default: LibraryReimportSection, IMPORT_FOLDERS } = await import("./LibraryReimportSection");
const { ConfirmContext } = await import("../../hooks/useConfirm");
const { ToastContext } = await import("../../hooks/useToast");

const idle = {
  running: false,
  finishedAt: null,
  cancelled: false,
  error: null,
  result: null,
  unmatched: [],
  processedJpegs: 0,
  totalJpegs: 0,
  processedRaws: 0,
  totalRaws: 0,
  jpegsRecovered: 0,
  jpegsAlreadyKnown: 0,
  jpegsRelinked: 0,
  jpegsMoved: 0,
  jpegsIgnored: 0,
  jpegsRejected: 0,
  jpegsHidden: 0,
  jpegsNotWildlife: 0,
  jpegsMaybeWildlife: 0,
  generalCount: 0,
  rawsRecovered: 0,
  rawsAlreadyKnown: 0,
  rawsRelinked: 0,
  rawsMoved: 0,
  rawsUnmatched: 0,
  currentFolder: 0,
  folders: [],
};

function renderSection(folders?: string[]) {
  render(
    <MemoryRouter initialEntries={[{ pathname: "/settings/library", state: folders && { [IMPORT_FOLDERS]: folders } }]}>
      <ToastContext.Provider
        value={{ success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }}
      >
        <ConfirmContext.Provider value={async () => true}>
          <LibraryReimportSection />
        </ConfirmContext.Provider>
      </ToastContext.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  status.value = idle;
  get.mockResolvedValue({ liferLibrary: false });
  post.mockResolvedValue({ added: true, coveredBy: null, contains: [] });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

describe("LibraryReimportSection, several folders", () => {
  it("imports pre-filled folders once, a nested one dropped, and watches them only when asked", async () => {
    renderSection(["/Photos/2023 Animals", "/Photos/2023 Animals/Spring", "/Photos/2025 Animals"]);
    const list = screen.getByRole("list", { name: "Folder to import" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Add folders…" }));
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", { name: "Remove /Photos/2025 Animals" }));

    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith("/library/reimport", {
        paths: ["/Photos/2023 Animals", "/Volumes/NAS/2024 Animals"],
        organize: false,
        cullMarks: "skip",
      }),
    );
    expect(post).not.toHaveBeenCalledWith("/library/watched-folders", expect.anything());

    fireEvent.click(screen.getByRole("checkbox", { name: "Keep watching these folders for new photos" }));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post).toHaveBeenCalledWith("/library/watched-folders", { path: "/Photos/2023 Animals", merge: true });
  });

  it("shows which folder is being read and each folder's counts, a gone one marked skipped", () => {
    status.value = {
      ...idle,
      running: true,
      phase: "jpegs",
      processed: 1240,
      total: 3800,
      processedJpegs: 1240,
      totalJpegs: 3800,
      currentFolder: 2,
      folders: [
        { path: "/Photos/2023 Animals", files: 2400, added: 2100, alreadyKnown: 280, leftOut: 20, missing: false },
        { path: "/Photos/2024 Animals", files: 1400, added: 0, alreadyKnown: 0, leftOut: 0, missing: false },
        { path: "/Volumes/Gone/Birds", files: 0, added: 0, alreadyKnown: 0, leftOut: 0, missing: true },
      ],
    };
    renderSection(["/Photos/2023 Animals", "/Photos/2024 Animals", "/Volumes/Gone/Birds"]);
    expect(screen.getByText(/Folder 2 of 3, Photos: 1,240 of 3,800/)).toBeTruthy();
    expect(screen.getByText("2,400 files, 2,100 added, 280 already in Lifer, 20 without wildlife")).toBeTruthy();
    expect(screen.getByText("Reading now, 1,400 files")).toBeTruthy();
    expect(screen.getByText("Skipped: not connected")).toBeTruthy();
  });

  it("rebuilds the folders and their notes from the run after a reload", () => {
    status.value = {
      ...idle,
      running: true,
      phase: "jpegs",
      currentFolder: 1,
      folders: [
        { path: "/Photos/2023 Animals", files: 2400, added: 10, alreadyKnown: 0, leftOut: 0, missing: false },
        { path: "/Photos/2024 Animals", files: null, added: 0, alreadyKnown: 0, leftOut: 0, missing: false },
      ],
    };
    renderSection();
    const list = screen.getByRole("list", { name: "Folder to import" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("Reading now, 2,400 files, 10 added")).toBeTruthy();
    expect(screen.getByText("Waiting")).toBeTruthy();
  });

  it("adds dropped folders by their path, or says to use the button where it can't know it", async () => {
    const drop = () =>
      fireEvent.drop(screen.getByText("Folder").closest("div[class*=transition]")!, {
        dataTransfer: {
          types: ["Files"],
          files: [new File([], "2022 Animals")],
          items: [{ kind: "file", webkitGetAsEntry: () => ({ isDirectory: true }) }],
        },
      });
    renderSection();
    drop();
    expect(
      await screen.findByText("Dropping folders works in the desktop app. Here, use Choose folders."),
    ).toBeTruthy();

    const invoke = vi.fn(async () => ["/Volumes/NAS/2022 Animals", "/Volumes/NAS/2023 Animals"]);
    (window as unknown as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
    try {
      drop();
      const list = await screen.findByRole("list", { name: "Folder to import" });
      await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(2));
      expect(invoke).toHaveBeenCalledWith("dropped_folders");
      expect(screen.queryByText(/Dropping folders/)).toBeNull();
    } finally {
      delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
    }
  });

  it("checks a Windows network share or forward-slash drive path for being a Lifer library", async () => {
    for (const path of ["\\\\NAS\\Photos\\OldLifer", "C:/Photos/OldLifer"]) {
      get.mockClear();
      renderSection([path]);
      await waitFor(() => expect(get).toHaveBeenCalledWith(expect.stringContaining("inspect-folder")));
      cleanup();
    }
  });

  it("offers Move to Wildlife for photos a folder import added as General, fetching their ids on the click", async () => {
    status.value = { ...idle, finishedAt: "2026-12-24T10:00:00Z", generalCount: 3 };
    get.mockImplementation((path: string) =>
      Promise.resolve(path === "/library/reimport/general-ids" ? { captureIds: ["c1", "c2", "c3"] } : {}),
    );
    post.mockResolvedValue({ moved: 3, undoToken: null, background: false });
    renderSection();
    expect(await screen.findByText(/3 photos added as General photos/)).toBeTruthy();
    expect(get).not.toHaveBeenCalledWith("/library/reimport/general-ids");
    fireEvent.click(screen.getByRole("button", { name: "Move them to Wildlife" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/captures/move-mode", { captureIds: ["c1", "c2", "c3"], mode: "wildlife" }),
    );
  });
});
