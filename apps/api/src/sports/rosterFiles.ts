import { facetValueProblem } from "@lifer/shared";

export type RosterFormat = "lines" | "photomechanic" | "csv";
export interface RosterRow {
  number: string;
  name: string;
  team: string;
  season: string;
  /** Entry lists' CSV columns (vehicles/entryLists.ts); a roster leaves them out. */
  car?: string;
  class?: string;
  /** 1-based line in the file, on a parsed row. */
  line?: number;
}
export type RosterProblemCode =
  | "too_large"
  | "too_many_lines"
  | "bad_encoding"
  | "bad_header"
  | "line_too_long"
  | "missing_number"
  | "bad_number"
  | "missing_name"
  | "bad_name"
  | "bad_quotes"
  | "duplicate_number";
export interface RosterProblem {
  /** 1-based line in the file; 0 for whole-file problems. */
  line: number;
  code: RosterProblemCode;
}
export interface RosterParse {
  rows: RosterRow[];
  problems: RosterProblem[];
  /** Distinct non-empty team values, so the caller can ask which one a mixed file means. */
  teams: string[];
}

export const MAX_ROSTER_BYTES = 1_000_000;
export const MAX_ROSTER_LINES = 5000;
export const MAX_ROSTER_LINE_CHARS = 500;
const NUMBER_RE = /^[0-9A-Za-z-]{1,8}$/;
const CSV_HEADER = ["number", "name", "team", "season"] as const;
// Read when the header has them; only entry lists write them.
const OPTIONAL_COLUMNS = ["car", "class"] as const;

const refuse = (code: RosterProblemCode): RosterParse => ({
  rows: [],
  problems: [{ line: 0, code }],
  teams: [],
});

/** Control characters (tabs included) become spaces; whitespace collapses. */
const clean = (s: string) =>
  s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .normalize("NFC");

function decode(input: string | Uint8Array): string | null {
  if (typeof input === "string") return input.replace(/^\uFEFF/, "");
  let enc = "utf-8";
  const bytes = input;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) enc = "utf-16le";
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) enc = "utf-16be";
  try {
    return new TextDecoder(enc, { fatal: true, ignoreBOM: false }).decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
}

/** One line of CSV. Quoted fields may hold commas and doubled quotes; a quote never spans lines. */
function splitCsv(line: string): string[] | null {
  const out: string[] = [];
  let i = 0;
  for (;;) {
    let field = "";
    if (line[i] === '"') {
      i++;
      for (;;) {
        if (i >= line.length) return null;
        if (line[i] === '"') {
          if (line[i + 1] === '"') {
            field += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        field += line[i++];
      }
      if (i < line.length && line[i] !== ",") return null;
    } else {
      const end = line.indexOf(",", i);
      const stop = end === -1 ? line.length : end;
      field = line.slice(i, stop);
      if (field.includes('"')) return null;
      i = stop;
    }
    out.push(field);
    if (i >= line.length) return out;
    i++; // the comma
    if (i >= line.length) {
      out.push("");
      return out;
    }
  }
}

export function parseRoster(input: string | Uint8Array, format: RosterFormat): RosterParse {
  const bytes = typeof input === "string" ? Buffer.byteLength(input) : input.length;
  if (bytes > MAX_ROSTER_BYTES) return refuse("too_large");
  const text = decode(input);
  if (text === null) return refuse("bad_encoding");

  const lines = text.split(/\r\n|\r|\n/);
  if (lines.at(-1) === "") lines.pop();
  if (lines.length > MAX_ROSTER_LINES) return refuse("too_many_lines");

  const rows: RosterRow[] = [];
  const problems: RosterProblem[] = [];
  const seen = new Set<string>();
  let cols: Record<string, number> | null = null;
  let halted = false;

  lines.forEach((raw, idx) => {
    const line = idx + 1;
    if (halted || raw.trim() === "") return;
    if (raw.length > MAX_ROSTER_LINE_CHARS) {
      problems.push({ line, code: "line_too_long" });
      return;
    }
    let number: string;
    let name: string;
    let team = "";
    let season = "";
    const extra: Pick<RosterRow, "car" | "class"> = {};
    if (format === "csv") {
      const f = splitCsv(raw);
      if (!f) {
        problems.push({ line, code: "bad_quotes" });
        return;
      }
      if (!cols) {
        const head = f.map((h) => clean(h).toLowerCase());
        if (!head.includes("number") || !head.includes("name")) {
          problems.push({ line, code: "bad_header" });
          halted = true;
          return;
        }
        cols = Object.fromEntries([...CSV_HEADER, ...OPTIONAL_COLUMNS].map((h) => [h, head.indexOf(h)]));
        return;
      }
      const at = (h: string) => (cols![h]! >= 0 ? unguard(clean(f[cols![h]!] ?? "")) : "");
      number = at("number");
      name = at("name");
      team = at("team");
      season = at("season");
      for (const c of OPTIONAL_COLUMNS) if (cols[c]! >= 0) extra[c] = at(c);
    } else if (format === "photomechanic") {
      const tab = raw.indexOf("\t");
      number = clean(tab === -1 ? raw : raw.slice(0, tab));
      name = tab === -1 ? "" : clean(raw.slice(tab + 1));
    } else {
      const t = raw.trim();
      const sp = t.search(/\s/);
      number = sp === -1 ? t : t.slice(0, sp);
      name = sp === -1 ? "" : clean(t.slice(sp));
    }
    if (!number) return void problems.push({ line, code: "missing_number" });
    if (!NUMBER_RE.test(number)) return void problems.push({ line, code: "bad_number" });
    if (!name) return void problems.push({ line, code: "missing_name" });
    // Names become Player| tags.
    if (facetValueProblem(name)) return void problems.push({ line, code: "bad_name" });
    const key = `${team}\u0000${season}\u0000${number}`;
    if (seen.has(key)) return void problems.push({ line, code: "duplicate_number" });
    seen.add(key);
    rows.push({ number, name, team, season, ...extra, line });
  });

  if (halted) return { rows: [], problems, teams: [] };
  const teams = [...new Set(rows.map((r) => r.team).filter(Boolean))];
  return { rows, problems, teams };
}

// A spreadsheet runs a cell starting = + - @ as a formula, so export prefixes ' and parse drops it.
// Leading quotes before one of those get one more, so a name that really starts with ' survives.
const FORMULA_RE = /^'*[=+\-@]/;
const unguard = (s: string) => (FORMULA_RE.test(s) && s.startsWith("'") ? s.slice(1) : s);
const csvField = (raw: string) => {
  const s = FORMULA_RE.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** `columns` names the CSV's columns from RosterRow's fields; a roster's are number,name,team,season. */
export function formatRoster(
  rows: RosterRow[],
  format: RosterFormat,
  columns: readonly Exclude<keyof RosterRow, "line">[] = CSV_HEADER,
): string {
  const out =
    format === "csv"
      ? [columns.join(","), ...rows.map((r) => columns.map((c) => csvField(r[c] ?? "")).join(","))]
      : rows.map((r) => `${clean(r.number)}${format === "photomechanic" ? "\t" : " "}${clean(r.name)}`);
  return out.length ? out.join("\n") + "\n" : "";
}
