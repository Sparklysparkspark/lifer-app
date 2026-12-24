// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import FolderTree from "./FolderTree";

describe("FolderTree", () => {
  it("keeps a folder's mode marker whole under a long name", () => {
    const name = "/a/very/long/folder/path/that/fills/a/phone/width/library";
    render(
      <FolderTree
        nodes={[{ key: "a", parent: null, name, count: 1200, hint: "Wildlife" }]}
        checked={new Set()}
        inherits
        onToggle={() => {}}
        label="Folders"
      />,
    );
    expect(screen.getByText("Wildlife").className).toContain("whitespace-nowrap");
  });
});
