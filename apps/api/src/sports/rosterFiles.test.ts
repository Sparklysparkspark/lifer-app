import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { formatRoster, parseRoster, type RosterFormat, type RosterRow } from "./rosterFiles.js";

const fx = (n: string) => readFileSync(new URL(`./__fixtures__/${n}`, import.meta.url));
const row = (number: string, name: string, team = "", season = ""): RosterRow => ({ number, name, team, season });

describe("parseRoster", () => {
  it("reads number name lines", () => {
    const r = parseRoster(fx("roster-lines.txt"), "lines");
    expect(r.rows.map((x) => [x.number, x.name])).toEqual([
      ["7", "Sam Lee"],
      ["12", "Ana Ortiz"],
      ["00", "Pat Nguyen"],
    ]);
    expect(r.problems).toEqual([]);
  });

  it("reads Photo Mechanic files with a BOM, CRLF and tabs", () => {
    const r = parseRoster(fx("roster-pm-bom.txt"), "photomechanic");
    expect(r.rows).toMatchObject([row("7", "Sam Lee"), row("12", "Ana Ortiz")]);
    expect(r.problems).toEqual([]);
  });

  it("reads CSV with quoted commas and quotes, and lists two teams without flagging cross-team numbers", () => {
    const r = parseRoster(fx("roster.csv"), "csv");
    expect(r.rows).toHaveLength(3);
    expect(r.rows[0]!.name).toBe("Lee, Sam");
    expect(r.rows[1]!.name).toBe('Ana "AJ" Ortiz');
    expect(r.teams).toEqual(["Harbor Hawks", "Ridge Owls"]);
    expect(r.problems).toEqual([]);
  });

  it("reports duplicates, missing names, bad numbers and long lines per line without throwing", () => {
    const text = `7 Sam Lee\n7 Dup Person\n9\nab!c Odd\n11 ${"x".repeat(501)}\n\n12 Ok Name`;
    const r = parseRoster(text, "lines");
    expect(r.rows.map((x) => x.number)).toEqual(["7", "12"]);
    expect(r.problems).toEqual([
      { line: 2, code: "duplicate_number" },
      { line: 3, code: "missing_name" },
      { line: 4, code: "bad_number" },
      { line: 5, code: "line_too_long" },
    ]);
  });

  it("flags duplicates within one team and season only", () => {
    const r = parseRoster("number,name,team,season\n7,A,T1,2026\n7,B,T1,2025\n7,C,T1,2026\n", "csv");
    expect(r.problems).toEqual([{ line: 4, code: "duplicate_number" }]);
  });

  it("refuses a CSV without a header, and an unterminated quote", () => {
    expect(parseRoster("7,Sam Lee\n", "csv").problems).toEqual([{ line: 1, code: "bad_header" }]);
    const r = parseRoster('number,name\n7,"Sam\n8,Ana\n', "csv");
    expect(r.problems).toEqual([{ line: 2, code: "bad_quotes" }]);
    expect(r.rows).toMatchObject([row("8", "Ana")]);
    expect(r.rows[0]!.line).toBe(3);
  });

  it("handles 300 lines, and refuses 5,001 lines", () => {
    const n = (c: number) => Array.from({ length: c }, (_, i) => `${i + 1} Player ${i + 1}`).join("\n");
    expect(parseRoster(n(300), "lines").rows).toHaveLength(300);
    expect(parseRoster(n(5000), "lines").rows).toHaveLength(5000);
    expect(parseRoster(n(5001), "lines")).toEqual({
      rows: [],
      problems: [{ line: 0, code: "too_many_lines" }],
      teams: [],
    });
  });

  it("refuses over 1 MB before parsing, by bytes not characters", () => {
    expect(parseRoster(new Uint8Array(1_000_001), "lines").problems).toEqual([{ line: 0, code: "too_large" }]);
    expect(parseRoster(String.fromCharCode(0x20ac).repeat(400_000), "lines").problems).toEqual([
      { line: 0, code: "too_large" },
    ]);
  });

  it("handles odd encodings: UTF-16 with a BOM, invalid UTF-8", () => {
    const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("7 Sam Lee\n", "utf16le")]);
    expect(parseRoster(u16, "lines").rows).toMatchObject([row("7", "Sam Lee")]);
    expect(parseRoster(new Uint8Array([0x37, 0x20, 0xff, 0xfe, 0xfd]), "lines").problems).toEqual([
      { line: 0, code: "bad_encoding" },
    ]);
  });

  it("cleans control characters and normalises names", () => {
    const r = parseRoster("7 Sam\u0007  Lee\t\tJr\n8 José Ruiz", "lines");
    expect(r.rows[0]!.name).toBe("Sam Lee Jr");
    expect(r.rows[1]!.name).toBe("Jos" + String.fromCharCode(0xe9) + " Ruiz");
  });

  it("survives empty input and garbage", () => {
    for (const f of ["lines", "photomechanic", "csv"] as RosterFormat[]) {
      expect(parseRoster("", f)).toEqual({ rows: [], problems: [], teams: [] });
      expect(() => parseRoster('\0\0"",,,\t\t\n"', f)).not.toThrow();
    }
  });
});

describe("formatRoster", () => {
  it("round-trips lines and Photo Mechanic byte for byte", () => {
    const rows = Array.from({ length: 300 }, (_, i) => row(String(i + 1), `Player ${i + 1}`));
    for (const f of ["lines", "photomechanic"] as RosterFormat[]) {
      const out = formatRoster(rows, f);
      expect(formatRoster(parseRoster(out, f).rows, f)).toBe(out);
    }
  });

  it("round-trips CSV with commas and quotes byte for byte", () => {
    const rows = [row("7", "Lee, Sam", "Harbor Hawks", "2026"), row("12", 'Ana "AJ" Ortiz', "Ridge Owls", "2026")];
    const out = formatRoster(rows, "csv");
    expect(out).toContain('"Lee, Sam"');
    const back = parseRoster(out, "csv");
    expect(back.rows).toMatchObject(rows);
    expect(formatRoster(back.rows, "csv")).toBe(out);
  });

  it("guards CSV cells a spreadsheet would run as a formula, and reads them back exactly", () => {
    const rows = [
      row("-5", "=HYPERLINK(1)", "+Lions", "@2026"),
      row("6", "'=Already quoted", "Harbor Hawks", ""),
      row("7", "'Ohana Kai", "-", ""),
    ];
    const out = formatRoster(rows, "csv");
    expect(out.split("\n")[1]).toBe("'-5,'=HYPERLINK(1),'+Lions,'@2026");
    expect(out).toContain("''=Already quoted");
    expect(out).toContain("'Ohana Kai,'-,");
    const back = parseRoster(out, "csv");
    expect(back.rows).toMatchObject(rows);
    expect(formatRoster(back.rows, "csv")).toBe(out);
  });

  it("flags names that can't be a Player tag", () => {
    const res = parseRoster(`1 Sam|Lee\n2 ${"x".repeat(201)}\n3 Sam Lee\n`, "lines");
    expect(res.problems).toEqual([
      { line: 1, code: "bad_name" },
      { line: 2, code: "bad_name" },
    ]);
    expect(res.rows).toMatchObject([row("3", "Sam Lee")]);
  });
});
