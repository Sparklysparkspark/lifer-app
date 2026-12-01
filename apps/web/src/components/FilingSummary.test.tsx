// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: {
    get: (...a: unknown[]) => get(...a),
    post: (...a: unknown[]) => post(...a),
    put: (...a: unknown[]) => put(...a),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));
const { default: FilingSummary } = await import("./FilingSummary");
const { resetAccountCaches } = await import("../lib/resource");

const EDIT = {
  layout: ["group", "species"],
  topFolder: null,
  subfolder: true,
  volumeIds: [],
  multiDrive: "fill",
  keepFreeGb: 20,
  folder: null,
};
const RAW_RULE = {
  layout: ["year", "date"],
  topFolder: "RAW",
  subfolder: false,
  volumeIds: ["t7"],
  multiDrive: "fill",
  keepFreeGb: 20,
  folder: "Photos",
};
const EDIT_RULE = {
  layout: ["group", "species"],
  topFolder: null,
  subfolder: false,
  volumeIds: [],
  multiDrive: "fill",
  keepFreeGb: 20,
  folder: "/Users/me/Pictures/Wildlife",
};

beforeEach(() => {
  resetAccountCaches();
  get.mockImplementation((path: string) =>
    path === "/settings" ? Promise.resolve({ filingRules: { edit: EDIT } }) : new Promise(() => {}),
  );
  post.mockResolvedValue({
    scanned: 4000,
    complete: true,
    kinds: [
      {
        kind: "edit",
        verdict: "organized",
        files: 1200,
        coverage: 0.9,
        since: 2021,
        levels: ["group", "species"],
        examples: ["/Users/me/Pictures/Wildlife/Birds/Snowy Owl/IMG_2.jpg"],
        root: "/Users/me/Pictures/Wildlife",
        driveLabel: null,
        rule: EDIT_RULE,
      },
      {
        kind: "raw",
        verdict: "organized",
        files: 2800,
        coverage: 0.95,
        since: null,
        levels: ["year", "date"],
        examples: ["/Volumes/External SSD/Photos/RAW/2024/2024-05-12/IMG_1.CR3"],
        root: "/Volumes/External SSD/Photos",
        driveLabel: "External SSD",
        rule: RAW_RULE,
      },
      {
        kind: "video",
        verdict: "unorganized",
        files: 3,
        coverage: 0,
        since: null,
        levels: [],
        examples: [],
        root: "/x",
        driveLabel: null,
        rule: EDIT,
      },
    ],
  });
  put.mockImplementation((_p: string, body: unknown) => Promise.resolve({ filingRules: body }));
});

it("says how each kind is filed with real examples, and keeps it", async () => {
  const onChoose = vi.fn();
  render(
    <FilingSummary folders={["/Volumes/External SSD/Photos", "/Users/me/Pictures/Wildlife"]} onChoose={onChoose} />,
  );
  expect(post).toHaveBeenCalledWith("/settings/filing-rules/detect", {
    folders: ["/Volumes/External SSD/Photos", "/Users/me/Pictures/Wildlife"],
  });
  const sentence = await screen.findByText(/Looks like you file/);
  expect(sentence.textContent).toBe(
    "Looks like you file RAWs by date on External SSD and edits by group and species in Pictures › Wildlife since 2021.",
  );
  expect(screen.getByTitle("/Volumes/External SSD/Photos/RAW/2024/2024-05-12/IMG_1.CR3")).toBeTruthy();
  expect(screen.getByTitle("/Users/me/Pictures/Wildlife/Birds/Snowy Owl/IMG_2.jpg")).toBeTruthy();

  await waitFor(() => expect(get.mock.calls.some(([path]) => path === "/settings")).toBe(true));
  fireEvent.click(screen.getByRole("button", { name: "Keep my structure" }));
  await waitFor(() => expect(onChoose).toHaveBeenCalledWith("kept"));
  // The unorganized videos keep filing like edits.
  expect(put).toHaveBeenCalledWith("/settings/filing-rules", { edit: EDIT_RULE, raw: RAW_RULE });
});

it("offers a layout when nothing follows a pattern", async () => {
  post.mockResolvedValue({ scanned: 10, complete: true, kinds: [] });
  const onChoose = vi.fn();
  render(<FilingSummary folders={["/x"]} onChoose={onChoose} />);
  fireEvent.click(await screen.findByRole("button", { name: "Pick a layout" }));
  expect(onChoose).toHaveBeenCalledWith("layout");
});
