// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import LightroomScope, { type CatalogTree } from "./LightroomScope";

const WHOLE = { folders: [], subfolders: true, collections: [] };

const tree: CatalogTree = {
  folders: [
    { path: "/p/", parent: null, name: "Photos", count: 0, total: 30 },
    { path: "/p/2024/", parent: "/p/", name: "2024", count: 5, total: 15 },
    { path: "/p/2024/Animals/", parent: "/p/2024/", name: "Animals", count: 10, total: 10 },
    { path: "/p/2025/", parent: "/p/", name: "2025", count: 5, total: 15 },
    { path: "/p/2025/Animals/", parent: "/p/2025/", name: "Animals", count: 10, total: 10 },
  ],
  collections: [
    { id: 1, parent: null, name: "Trips", set: true, count: 4 },
    { id: 2, parent: 1, name: "Pond", set: false, count: 4 },
  ],
  smartCollections: 3,
  scope: null,
};

describe("LightroomScope", () => {
  it("picks folders across years by filtering, and collections, as one scope", () => {
    const onDone = vi.fn();
    render(<LightroomScope tree={tree} scope={WHOLE} onDone={onDone} onCancel={() => {}} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Filter by name" }), { target: { value: "anim" } });
    const animals = screen.getAllByRole("checkbox", { name: /Animals/ });
    expect(animals).toHaveLength(2);
    animals.forEach((box) => fireEvent.click(box));

    fireEvent.click(screen.getByRole("button", { name: /Collections/ }));
    expect(screen.getByText(/Smart collections can't be read/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /Trips/ }));
    // The set brings its collections, shown checked and fixed.
    fireEvent.click(screen.getByRole("button", { name: "Show what's in Trips" }));
    const pond = screen.getByRole("checkbox", { name: /Pond/ }) as HTMLInputElement;
    expect(pond.checked && pond.disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledWith({
      folders: ["/p/2024/Animals/", "/p/2025/Animals/"],
      subfolders: true,
      collections: [1],
    });
  });

  it("starts from the remembered scope and clears back to the whole catalogue", () => {
    const onDone = vi.fn();
    render(
      <LightroomScope
        tree={tree}
        scope={{ folders: ["/p/2024/"], subfolders: false, collections: [] }}
        onDone={onDone}
        onCancel={() => {}}
      />,
    );
    // Without subfolders, a folder counts only its own photos.
    fireEvent.click(screen.getByRole("button", { name: "Show what's in Photos" }));
    expect((screen.getByRole("checkbox", { name: /2024/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("checkbox", { name: /2024/ }).closest("li")?.textContent).toContain("5");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledWith({ folders: [], subfolders: false, collections: [] });
  });
});
