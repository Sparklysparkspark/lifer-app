// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import TagEditor from "./TagEditor";
import { expandTyped, rosterSuggestions, type RosterEntry } from "../pages/sports/rosterCodes";

afterEach(cleanup);

const roster: RosterEntry[] = [
  { name: "Sam Lee", number: "23", team: "Riverside Lions", first: true },
  { name: "Jo Park", number: "23", team: "Harbor Hawks", first: false },
];
const field = () => screen.getByRole("textbox");

describe("TagEditor", () => {
  it("without suggest or expand, adds what is typed and offers existing tags as before", () => {
    const onChange = vi.fn();
    render(<TagEditor tags={["a"]} existingTags={["sunset", "sunrise"]} onChange={onChange} compact />);
    fireEvent.change(field(), { target: { value: "=23=" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith(["a", "=23="]);
    fireEvent.change(field(), { target: { value: "sun" } });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["sunset", "sunrise"]);
    // Arrows pick a suggestion; Enter adds it.
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith(["a", "sunrise"]);
  });

  it("expands a typed code and adds a roster suggestion's tags at once", () => {
    const onChange = vi.fn();
    render(
      <TagEditor
        tags={[]}
        onChange={onChange}
        compact
        suggest={(d) => rosterSuggestions(roster, d)}
        expand={(x) => expandTyped(roster, x)}
      />,
    );
    fireEvent.change(field(), { target: { value: "=23=" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith(["Player|Sam Lee", "Number|23", "Team|Riverside Lions"]);

    fireEvent.change(field(), { target: { value: "#23" } });
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["#23 Sam Lee (Riverside Lions)", "#23 Jo Park (Harbor Hawks)"]);
    fireEvent.mouseDown(options[1]!);
    expect(onChange).toHaveBeenLastCalledWith(["Player|Jo Park", "Number|23", "Team|Harbor Hawks"]);
  });

  it("shows a facet tag as its label and value, and removes the stored tag", () => {
    const onChange = vi.fn();
    render(<TagEditor tags={["Team|Riverside Lions", "Player|Sam Lee", "sunset"]} onChange={onChange} compact />);
    expect(screen.getByText("Team: Riverside Lions")).toBeTruthy();
    expect(screen.getByText("Player: Sam Lee")).toBeTruthy();
    expect(screen.getByText("sunset")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Riverside Lions/ }));
    expect(onChange).toHaveBeenLastCalledWith(["Player|Sam Lee", "sunset"]);
  });
});
