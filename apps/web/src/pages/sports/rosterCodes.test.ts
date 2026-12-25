import { describe, expect, it } from "vitest";
import { expandTyped, rosterFormat, rosterSuggestions, typedNumber, type RosterEntry } from "./rosterCodes";

const entries: RosterEntry[] = [
  { name: "Sam Lee", number: "23", team: "Riverside Lions", first: true },
  { name: "Ana Ortiz", number: "2", team: "Riverside Lions", first: true },
  { name: "Jo Park", number: "23", team: "Harbor Hawks", first: false },
  { name: "Kim Sato", number: null, team: null, first: false },
];

describe("rosterCodes", () => {
  it("reads #23 and =23= as numbers, nothing else", () => {
    expect(typedNumber("#23")).toBe("23");
    expect(typedNumber(" =23= ")).toBe("23");
    expect(typedNumber("=23")).toBeNull();
    expect(typedNumber("#")).toBeNull();
    expect(typedNumber("Sam")).toBeNull();
  });

  it("expands a code to the player, their number and team, the event's teams first", () => {
    expect(expandTyped(entries, "=23=")).toEqual(["Player|Sam Lee", "Number|23", "Team|Riverside Lions"]);
    expect(expandTyped(entries, "#2")).toEqual(["Player|Ana Ortiz", "Number|2", "Team|Riverside Lions"]);
    // Nobody wears it: just the number.
    expect(expandTyped(entries, "#99")).toEqual(["Number|99"]);
    // Two players wear it on the first teams: the number only, the list offers both.
    const twice = [...entries, { name: "Lu Chen", number: "23", team: "Riverside Lions", first: true }];
    expect(expandTyped(twice, "#23")).toEqual(["Number|23"]);
  });

  it("expands an exact roster name and leaves other text alone", () => {
    expect(expandTyped(entries, "kim sato")).toEqual(["Player|Kim Sato"]);
    expect(expandTyped(entries, "sunset")).toBeNull();
  });

  it("suggests by number prefix and by word prefix, the event's teams first", () => {
    expect(rosterSuggestions(entries, "#2").map((s) => s.label)).toEqual([
      "#2 Ana Ortiz (Riverside Lions)",
      "#23 Sam Lee (Riverside Lions)",
      "#23 Jo Park (Harbor Hawks)",
    ]);
    expect(rosterSuggestions(entries, "=23=").map((s) => s.label)).toHaveLength(2);
    expect(rosterSuggestions(entries, "sa le").map((s) => s.label)).toEqual(["#23 Sam Lee (Riverside Lions)"]);
    // Finishing a word never loses a match.
    expect(rosterSuggestions(entries, "Sam Lee").map((s) => s.label)).toEqual(["#23 Sam Lee (Riverside Lions)"]);
    expect(rosterSuggestions(entries, "")).toEqual([]);
  });

  it("tells a roster file's format from its name and first line", () => {
    expect(rosterFormat("lions.csv", "23,Sam Lee")).toBe("csv");
    expect(rosterFormat("", "\uFEFFnumber,name,team,season\n23,Sam Lee,,")).toBe("csv");
    expect(rosterFormat("codes.txt", "23\tSam Lee\n")).toBe("photomechanic");
    expect(rosterFormat("", "23 Sam Lee")).toBe("lines");
  });
});
