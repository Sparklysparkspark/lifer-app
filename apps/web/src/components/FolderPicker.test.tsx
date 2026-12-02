// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
vi.mock("../api/client", () => ({
  api: { get: (url: string) => get(url), post: (url: string, body: unknown) => post(url, body) },
}));
const { FolderBrowser } = await import("./FolderPicker");

afterEach(() => {
  cleanup();
  get.mockReset();
});

// Remembered state (docs/docs/contributing/remembered-state.md): the last export folder.
describe("FolderBrowser", () => {
  it("falls back to the top level when the remembered folder is gone or unplugged", async () => {
    get.mockImplementation((url: string) =>
      url.includes("path=")
        ? Promise.reject(new Error("gone"))
        : Promise.resolve({ path: "/home/me", parent: null, entries: [] }),
    );
    render(<FolderBrowser initialPath="/Volumes/unplugged/exports" onChoose={() => {}} onCancel={() => {}} />);
    await waitFor(() => expect(screen.getByTitle("/home/me")).toBeTruthy());
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("makes a new folder where it is and opens it, ready to use", async () => {
    get.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes("Wildlife")
          ? { path: "/trips/Belize 2026/Wildlife", parent: "/trips/Belize 2026", entries: [] }
          : { path: "/trips/Belize 2026", parent: "/trips", entries: [] },
      ),
    );
    post.mockResolvedValue({ path: "/trips/Belize 2026/Wildlife" });
    const onChoose = vi.fn();
    render(<FolderBrowser initialPath="/trips/Belize 2026" onChoose={onChoose} onCancel={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "New folder" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Folder name, like Wildlife" }), {
      target: { value: "Wildlife" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(screen.getByTitle("/trips/Belize 2026/Wildlife")).toBeTruthy());
    expect(post).toHaveBeenCalledWith("/settings/browse-directory/new-folder", {
      parent: "/trips/Belize 2026",
      name: "Wildlife",
    });
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
    expect(onChoose).toHaveBeenCalledWith("/trips/Belize 2026/Wildlife");
  });

  it("returns exactly the folder it shows, even an empty one just opened", async () => {
    get.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes("Wildlife")
          ? { path: "/Users/me/Desktop/Belize 2026/Wildlife", parent: "/Users/me/Desktop/Belize 2026", entries: [] }
          : {
              path: "/Users/me/Desktop/Belize 2026",
              parent: "/Users/me/Desktop",
              entries: [{ name: "Wildlife", path: "/Users/me/Desktop/Belize 2026/Wildlife" }],
            },
      ),
    );
    const onChoose = vi.fn();
    render(<FolderBrowser initialPath="/Users/me/Desktop/Belize 2026" onChoose={onChoose} onCancel={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Wildlife" }));
    await waitFor(() => expect(screen.getByTitle("/Users/me/Desktop/Belize 2026/Wildlife")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
    expect(onChoose).toHaveBeenCalledWith("/Users/me/Desktop/Belize 2026/Wildlife");
  });

  it("lays out Cancel, New folder, then Use this folder, and cancels on Escape", async () => {
    get.mockResolvedValue({ path: "/home/me/Pictures/2026 Belize trip", parent: "/home/me/Pictures", entries: [] });
    const onCancel = vi.fn();
    render(<FolderBrowser onChoose={() => {}} onCancel={onCancel} />);
    const use = await screen.findByRole("button", { name: "Use this folder" });
    const footer = [...use.parentElement!.querySelectorAll("button")].map((b) => b.textContent);
    expect(footer).toEqual(["Cancel", "New folder", "Use this folder"]);
    // The folder's own name leads, the full path is on hover.
    expect(screen.getByTitle("/home/me/Pictures/2026 Belize trip").textContent).toMatch(/^2026 Belize trip/);
    fireEvent.keyDown(use, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("with multiple, adds the folders ticked across levels, or the one shown when none are", async () => {
    get.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes("Archive")
          ? {
              path: "/photos/Archive",
              parent: "/photos",
              entries: [{ name: "Animals 2019", path: "/photos/Archive/Animals 2019" }],
            }
          : {
              path: "/photos",
              parent: null,
              entries: [
                { name: "Animals 2022", path: "/photos/Animals 2022" },
                { name: "Archive", path: "/photos/Archive" },
              ],
            },
      ),
    );
    const onChoose = vi.fn();
    render(<FolderBrowser multiple initialPath="/photos" onChoose={onChoose} onCancel={() => {}} />);
    expect(await screen.findByRole("button", { name: "Use this folder" })).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Choose Animals 2022" }));
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Choose Animals 2019" }));
    fireEvent.click(screen.getByRole("button", { name: "Add 2 folders" }));
    expect(onChoose).toHaveBeenCalledWith(["/photos/Animals 2022", "/photos/Archive/Animals 2019"]);

    fireEvent.click(screen.getByRole("checkbox", { name: "Choose Animals 2019" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Choose Animals 2019" }));
    expect(screen.getByRole("button", { name: "Add 2 folders" })).toBeTruthy();
  });

  it("without multiple, has no checkboxes", async () => {
    get.mockResolvedValue({ path: "/photos", parent: null, entries: [{ name: "A", path: "/photos/A" }] });
    render(<FolderBrowser onChoose={() => {}} onCancel={() => {}} />);
    expect(await screen.findByRole("button", { name: "A" })).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
