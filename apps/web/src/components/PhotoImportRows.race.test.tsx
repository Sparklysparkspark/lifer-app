// @vitest-environment jsdom
// Import clicked while a photo's check is still running.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastContext, type ToastApi } from "../hooks/useToast";
import { resetAccountCaches } from "../lib/resource";
import PhotoImportRows from "./PhotoImportRows";

const get = vi.fn();
const post = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: {
    get: (...a: unknown[]) => get(...a),
    post: (...a: unknown[]) => post(...a),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));
const uploadFile = vi.fn();
vi.mock("../hooks/useJobPoll", () => ({ useJobPoll: () => ({ status: null }) }));
vi.mock("../lib/tusUpload", () => ({ uploadFile: (...a: unknown[]) => uploadFile(...a), discardUpload: vi.fn() }));
vi.mock("../lib/localInference", () => ({
  computeClientVectors: vi.fn(async () => null),
  recordServerMatching: vi.fn(),
  shouldMatchLocally: () => false,
  prepareLocalInference: () => {},
  useLocalInferenceReady: () => false,
}));
const toast: ToastApi = { success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
const sungrebe = { id: "sp-sungrebe", scientific_name: "Heliornis fulica", common_name: "Sungrebe" };

beforeEach(() => {
  resetAccountCaches();
  localStorage.clear();
  vi.clearAllMocks();
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  get.mockImplementation((path: string) =>
    path === "/settings"
      ? Promise.resolve({ deploymentMode: "server", dataDir: "/data", libraryRoots: [] })
      : Promise.reject(new Error(`unexpected GET ${path}`)),
  );
  uploadFile.mockResolvedValue("up-1");
});

describe("PhotoImportRows: Import before the check finishes", () => {
  it("waits for the check, then imports the photo", async () => {
    let answerInspect!: (v: unknown) => void;
    post.mockImplementation((path: string) => {
      if (path === "/uploads/inspect") return new Promise((r) => (answerInspect = r));
      if (path === "/uploads") return Promise.resolve({ captureId: "cap-1" });
      if (path === "/places/apply") return Promise.resolve({});
      return Promise.reject(new Error(`unexpected POST ${path}`));
    });
    const onImported = vi.fn();
    const { container } = render(
      <MemoryRouter>
        <ToastContext.Provider value={toast}>
          <PhotoImportRows presetSpecies={sungrebe as never} onImported={onImported} />
        </ToastContext.Provider>
      </MemoryRouter>,
    );
    const input = container.querySelector<HTMLInputElement>('input[type="file"][accept]')!;
    fireEvent.change(input, { target: { files: [new File(["jpeg"], "6F9A9602.jpg", { type: "image/jpeg" })] } });
    await waitFor(() => expect(post.mock.calls.some((c) => c[0] === "/uploads/inspect")).toBe(true));
    fireEvent.click(await screen.findByRole("button", { name: "Import 1 photo" }));
    // Nothing is sent until the check has answered.
    await new Promise((r) => setTimeout(r, 20));
    expect(post.mock.calls.some((c) => c[0] === "/uploads")).toBe(false);
    await act(async () => {
      answerInspect({
        possibleDuplicate: null,
        suggestions: [],
        previewDataUrl: null,
        editedVersionOf: {
          captureId: "cap-0",
          speciesId: "sp-sungrebe",
          commonName: "Sungrebe",
          scientificName: "Heliornis fulica",
        },
        takenAt: "2026-11-11T09:43:00Z",
      });
    });
    await waitFor(() => expect(post.mock.calls.some((c) => c[0] === "/uploads")).toBe(true));
    await waitFor(() => expect(onImported).toHaveBeenCalled());
  });

  it("sends a label staged after Import was pressed", async () => {
    let importing = false;
    let answerSpace!: (v: unknown) => void;
    post.mockImplementation((path: string) => {
      if (path === "/uploads/inspect")
        return Promise.resolve({
          possibleDuplicate: null,
          suggestions: [],
          previewDataUrl: null,
          editedVersionOf: {
            captureId: "cap-0",
            speciesId: "sp-sungrebe",
            commonName: "Sungrebe",
            scientificName: "Heliornis fulica",
          },
          takenAt: "2026-11-11T09:43:00Z",
        });
      // Import's own space check holds, so the label lands while the import is under way.
      if (path === "/uploads/space" && importing) return new Promise((r) => (answerSpace = r));
      if (path === "/uploads") return Promise.resolve({ captureId: "cap-1" });
      if (path === "/places/apply") return Promise.resolve({});
      return Promise.reject(new Error(`unexpected POST ${path}`));
    });
    const { container } = render(
      <MemoryRouter>
        <ToastContext.Provider value={toast}>
          <PhotoImportRows presetSpecies={sungrebe as never} onImported={vi.fn()} />
        </ToastContext.Provider>
      </MemoryRouter>,
    );
    const input = container.querySelector<HTMLInputElement>('input[type="file"][accept]')!;
    fireEvent.change(input, { target: { files: [new File(["jpeg"], "6F9A9602.jpg", { type: "image/jpeg" })] } });
    const importButton = await screen.findByRole("button", { name: "Import 1 photo" });
    importing = true;
    fireEvent.click(importButton);
    await waitFor(() => expect(answerSpace).toBeDefined());

    fireEvent.click(screen.getByRole("button", { name: "Set place" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Label" }));
    fireEvent.change(await screen.findByLabelText("Label"), { target: { value: "Pond trail" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await act(async () => answerSpace({ tier: "ok", free: null, toFree: 0 }));

    await waitFor(() => expect(post.mock.calls.some((c) => c[0] === "/uploads")).toBe(true));
    const form = post.mock.calls.find((c) => c[0] === "/uploads")![1] as FormData;
    expect(form.get("locationLabel")).toBe("Pond trail");
  });
});
