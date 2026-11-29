// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import KeptEditsModal from "./KeptEditsModal";

const edits = [
  {
    captureId: "c1",
    file: "6F9A6761.cr3",
    fields: [{ field: "title" as const, current: "Veined Frog", wanted: "Veined Tree Frog" }],
  },
  {
    captureId: "c2",
    file: "6F9A3556.jpg",
    fields: [{ field: "caption" as const, current: "Final Rating: 3 Star", wanted: "Common Goldeneye" }],
  },
];

describe("KeptEditsModal", () => {
  it("shows what each photo says and what Lifer would write, and overwrites only the ticked ones", () => {
    const onOverwrite = vi.fn();
    render(<KeptEditsModal edits={edits} total={2} onClose={() => {}} onOverwrite={onOverwrite} />);
    expect(screen.getByText("Now: Veined Frog")).toBeTruthy();
    expect(screen.getByText("Lifer would write: Veined Tree Frog")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "6F9A3556.jpg" }));
    fireEvent.click(screen.getByRole("button", { name: "Overwrite 1 photo" }));
    expect(onOverwrite).toHaveBeenCalledWith(["c1"]);
  });

  it("says when the list holds only the first photos", () => {
    render(<KeptEditsModal edits={edits} total={600} onClose={() => {}} onOverwrite={() => {}} />);
    expect(screen.getByText("Showing the first 2 photos.")).toBeTruthy();
  });
});
