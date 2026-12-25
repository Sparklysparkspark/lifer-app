import { describe, expect, it } from "vitest";
import { formatEntries, parseEntries } from "./entryLists.js";

const BOM = "﻿";

describe("parseEntries", () => {
  it("reads a Photo Mechanic code file with a BOM, CRLF and tabs", () => {
    const r = parseEntries(`${BOM}46\tSam Lee\r\n7\tAna\t Ortiz\r\n`, "photomechanic");
    expect(r.entries).toMatchObject([
      { number: "46", player: "Sam Lee", team: null, car: null, class: null },
      { number: "7", player: "Ana Ortiz" },
    ]);
    expect(r.problems).toEqual([]);
  });

  it("reads CSV with quoted commas, a car and a class, and skips duplicate numbers across teams", () => {
    const r = parseEntries(
      `number,name,team,car,class\n46,"Lee, Sam",Harbour Racing,"Porsche 911 GT3",GT3\n46,Dup,Other,,\n9,Ana,x|y,,\n`,
      "csv",
    );
    expect(r.entries).toEqual([
      { number: "46", player: "Lee, Sam", team: "Harbour Racing", car: "Porsche 911 GT3", class: "GT3", line: 2 },
    ]);
    expect(r.problems).toEqual([
      { line: 3, code: "duplicate_number" },
      { line: 4, code: "bad_value" },
    ]);
  });

  it("takes 300 lines", () => {
    const text = Array.from({ length: 300 }, (_, i) => `${i + 1}\tDriver ${i + 1}`).join("\n");
    expect(parseEntries(text, "photomechanic").entries).toHaveLength(300);
  });

  it("round-trips export then import byte for byte", () => {
    const entries = Array.from({ length: 300 }, (_, i) => ({
      number: String(i + 1),
      player: `Driver, ${i + 1}`,
      team: i % 2 ? "Harbour Racing" : null,
      car: i % 3 ? `Make "${i}"` : null,
      class: i % 5 ? "GT3" : null,
    }));
    for (const f of ["csv", "photomechanic", "lines"] as const) {
      const out = formatEntries(entries, f);
      expect(formatEntries(parseEntries(out, f).entries, f)).toBe(out);
    }
    expect(parseEntries(formatEntries(entries, "csv"), "csv").entries.map(({ line: _, ...e }) => e)).toEqual(entries);
  });
});
