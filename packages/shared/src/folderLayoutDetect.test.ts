import { describe, expect, it } from "vitest";
import {
  datePatternOf,
  detectFolderLayout,
  normaliseName,
  ruleLayoutFrom,
  type DetectInput,
  type KindLayout,
  type NameKind,
} from "./folderLayoutDetect.js";

// A stand-in for the catalog and regions lookup.
const SPECIES: Array<[string, string, string]> = [
  ["Birds", "Bald Eagle", "Haliaeetus leucocephalus"],
  ["Birds", "Great Blue Heron", "Ardea herodias"],
  ["Birds", "Snowy Owl", "Bubo scandiacus"],
  ["Birds", "Lilac-breasted Roller", "Coracias caudatus"],
  ["Birds", "Secretarybird", "Sagittarius serpentarius"],
  ["Birds", "Common Kingfisher", "Alcedo atthis"],
  ["Birds", "Atlantic Puffin", "Fratercula arctica"],
  ["Birds", "Red-tailed Hawk", "Buteo jamaicensis"],
  ["Mammals", "Red Fox", "Vulpes vulpes"],
  ["Mammals", "African Elephant", "Loxodonta africana"],
  ["Mammals", "Leopard", "Panthera pardus"],
  ["Mammals", "Lion", "Panthera leo"],
  ["Mammals", "Moose", "Alces alces"],
  ["Mammals", "Cheetah", "Acinonyx jubatus"],
  ["Reptiles", "Nile Crocodile", "Crocodylus niloticus"],
  ["Reptiles", "Leopard Tortoise", "Stigmochelys pardalis"],
];
const NAMES = new Map<string, NameKind>();
for (const [group, common, sci] of SPECIES) {
  NAMES.set(group.toLowerCase(), "group");
  NAMES.set(common.toLowerCase(), "species");
  NAMES.set(sci.toLowerCase(), "species");
}
for (const c of ["kenya", "tanzania", "south africa", "botswana", "canada", "iceland", "usa"]) NAMES.set(c, "country");
for (const p of ["alberta", "ontario", "mpumalanga", "limpopo"]) NAMES.set(p, "province");
const lookup = (n: string) => NAMES.get(n) ?? null;

// Seeded, so a failure reproduces.
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(r: () => number, xs: T[]): T => xs[Math.floor(r() * xs.length)];
const pad = (n: number) => String(n).padStart(2, "0");
let counter = 1000;
const img = (ext: string) => `IMG_${counter++}.${ext}`;

const layout = (result: KindLayout[], kind: string) => result.find((l) => l.kind === kind)!;

describe("normaliseName", () => {
  it("reads the ways people write a species folder", () => {
    expect(normaliseName("Bald_Eagle")).toBe("bald eagle");
    expect(normaliseName("Eagle, Bald")).toBe("bald eagle");
    expect(normaliseName("03 Bald Eagle (2)")).toBe("bald eagle");
    expect(normaliseName("Snowy Owl 2")).toBe("snowy owl");
  });
});

describe("detectFolderLayout on messy libraries", () => {
  it("RAWs by date on a drive, exports by group and species, with drift and typos", () => {
    const r = rng(1);
    const files: DetectInput[] = [];
    for (let i = 0; i < 400; i++) {
      const y = pick(r, [2021, 2022, 2023, 2024]);
      const m = 1 + Math.floor(r() * 12);
      const d = 1 + Math.floor(r() * 28);
      const roll = r();
      const dir =
        roll < 0.55
          ? `${y}/${y}-${pad(m)}-${pad(d)}`
          : roll < 0.7
            ? `${y}/${y}-${pad(m)}-${pad(d)} ${pick(r, ["Kruger", "Yellowstone", "Masai Mara", "backyard"])}`
            : roll < 0.8
              ? `${y}/${y}${pad(m)}${pad(d)}`
              : roll < 0.88
                ? `${y}/${y}_${pad(m)}_${pad(d)}`
                : roll < 0.94
                  ? `${y}` // dumped straight in the year
                  : `${y}/${y}-${pad(m)}-${pad(d)}/Selects`;
      files.push({ path: `${dir}/${img(pick(r, ["CR3", "CR3", "NEF", "DNG"]))}` });
    }
    for (let i = 0; i < 200; i++) {
      const [group, common] = pick(r, SPECIES);
      const roll = r();
      const name =
        roll < 0.7
          ? common
          : roll < 0.8
            ? common.replace("ea", "ae") // typos
            : roll < 0.9
              ? common.replace(/ /g, "_")
              : `${common} 2`;
      const dir = r() < 0.9 ? `Exports/${group}/${name}` : `Exports/${name}`; // some missed the group folder
      files.push({ path: `${dir}/${img("jpg")}` });
    }
    const result = detectFolderLayout(files, lookup);
    const raw = layout(result, "raw");
    expect(raw.verdict).toBe("organized");
    expect(raw.levels).toEqual(["year", "date"]);
    expect(raw.topFolder).toBeNull();
    const edit = layout(result, "edit");
    expect(edit.verdict).toBe("organized");
    expect(edit.topFolder).toBe("Exports");
    expect(edit.levels).toEqual(["group", "species"]);
  });

  it("a species tree that drifted: mixed naming styles, missing groups, RAW subfolders sometimes", () => {
    const r = rng(2);
    const files: DetectInput[] = [];
    for (let i = 0; i < 500; i++) {
      const [group, common, sci] = pick(r, SPECIES);
      const roll = r();
      const name =
        roll < 0.5
          ? common
          : roll < 0.65
            ? sci
            : roll < 0.72
              ? common.split(" ").reverse().join(", ")
              : roll < 0.8
                ? `${common} - ${sci}`
                : roll < 0.87
                  ? common.toLowerCase()
                  : roll < 0.93
                    ? common.replace(/o/, "0").replace("Owl", "Owel") // typos the catalog won't know
                    : common;
      const g =
        r() < 0.15 ? group.toLowerCase() : r() < 0.1 ? `0${SPECIES.findIndex((s) => s[0] === group)} ${group}` : group;
      const base = r() < 0.88 ? `Wildlife/${g}/${name}` : `Wildlife/${name}`;
      const isRaw = r() < 0.5;
      const dir = isRaw && r() < 0.8 ? `${base}/RAW` : base;
      files.push({ path: `${dir}/${img(isRaw ? "NEF" : "jpg")}` });
    }
    files.push({ path: "Wildlife/To sort/DSC_0001.NEF" }, { path: "Wildlife/new folder (3)/DSC_0002.jpg" });
    const result = detectFolderLayout(files, lookup);
    const edit = layout(result, "edit");
    expect(edit.verdict).toBe("organized");
    expect(edit.levels).toEqual(["fixed:Wildlife", "group", "species"]);
    expect(edit.subfolder).toBeNull();
    const raw = layout(result, "raw");
    expect(raw.verdict).toBe("organized");
    expect(raw.levels).toEqual(["fixed:Wildlife", "group", "species"]);
    expect(raw.subfolder).toBe("RAW");
  });

  it("no organization: camera dumps, desktop folders, loose files", () => {
    const r = rng(3);
    const files: DetectInput[] = [];
    for (let i = 0; i < 300; i++) {
      const roll = r();
      const dir =
        roll < 0.35
          ? `DCIM/${pick(r, ["100CANON", "101CANON", "102CANON", "100MSDCF"])}`
          : roll < 0.5
            ? pick(r, ["New folder", "New folder (2)", "New folder (3)", "Untitled folder"])
            : roll < 0.65
              ? pick(r, ["To sort", "Unsorted", "misc", "Card dump 2"])
              : roll < 0.8
                ? pick(r, ["stuff from phone", "Dads camera", "hike", "photos jan", "good ones?"])
                : "";
      files.push({ path: `${dir ? `${dir}/` : ""}${img(pick(r, ["jpg", "CR2", "JPG", "mov"]))}` });
    }
    const result = detectFolderLayout(files, lookup);
    for (const l of result) expect(l.verdict).toBe("unorganized");
  });

  it("a changed habit: years and dates until 2019, trips with species folders since 2020", () => {
    const r = rng(4);
    const files: DetectInput[] = [];
    for (let i = 0; i < 300; i++) {
      const y = 2014 + Math.floor(r() * 6);
      const m = 1 + Math.floor(r() * 12);
      files.push({ path: `${y}/${y}-${pad(m)}-${pad(1 + Math.floor(r() * 28))}/${img("jpg")}`, year: y });
    }
    for (let i = 0; i < 300; i++) {
      const y = 2020 + Math.floor(r() * 5);
      const trip = pick(r, [
        `${y}-06 Botswana`,
        `${y}-02 Iceland puffins`,
        `Kenya ${y}`,
        `${y} Alberta road trip`,
        `${y}-09-14 Kruger`,
      ]);
      const [, common] = pick(r, SPECIES);
      const sp = r() < 0.85 ? common : common.replace("e", "3");
      files.push({ path: `Trips/${trip}/${sp}/${img("jpg")}`, year: y });
    }
    const edit = layout(detectFolderLayout(files, lookup), "edit");
    expect(edit.since).toBe(2020);
    expect(edit.topFolder).toBeNull();
    expect(edit.levels).toEqual(["fixed:Trips", "trip", "species"]);
    expect(edit.verdict).toBe("organized");
  });

  it("by place: country, then park or area names it can't look up, then dates in two formats", () => {
    const r = rng(5);
    const places: Record<string, string[]> = {
      Kenya: ["Masai Mara", "Samburu", "Amboseli", "Lake Nakuru"],
      Tanzania: ["Serengeti", "Ngorongoro", "Tarangire"],
      "South Africa": ["Kruger NP", "Kgalagadi", "Addo"],
      Botswana: ["Chobe", "Okavango Delta", "Moremi"],
    };
    const files: DetectInput[] = [];
    for (let i = 0; i < 400; i++) {
      const country = pick(r, Object.keys(places));
      const place = pick(r, places[country]);
      const y = 2019 + Math.floor(r() * 5);
      const m = 1 + Math.floor(r() * 12);
      const d = 1 + Math.floor(r() * 28);
      const date = r() < 0.7 ? `${y}-${pad(m)}-${pad(d)}` : `${pad(d)}.${pad(m)}.${y}`;
      const dir = r() < 0.9 ? `${country}/${place}/${date}` : `${country}/${place}`; // some days not split out
      files.push({ path: `${dir}/${img(r() < 0.6 ? "ARW" : "jpg")}` });
    }
    const result = detectFolderLayout(files, lookup);
    for (const kind of ["raw", "edit"]) {
      const l = layout(result, kind);
      expect(l.verdict).toBe("organized");
      expect(l.levels).toEqual(["country", "named", "date"]);
    }
  });

  it("year then month in three spellings, about a third of the files dumped in the year folder", () => {
    const r = rng(6);
    const files: DetectInput[] = [];
    const names = [
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    ];
    for (let i = 0; i < 300; i++) {
      const y = 2018 + Math.floor(r() * 6);
      const m = Math.floor(r() * 12);
      const roll = r();
      const dir =
        roll < 0.3
          ? `${y}/${pad(m + 1)} ${names[m]}`
          : roll < 0.5
            ? `${y}/${pad(m + 1)}`
            : roll < 0.65
              ? `${y}/${names[m]}`
              : `${y}`;
      files.push({ path: `Photos/${dir}/${img("jpg")}` });
    }
    const edit = layout(detectFolderLayout(files, lookup), "edit");
    expect(edit.levels).toEqual(["fixed:Photos", "year", "month"]);
    expect(edit.verdict).toBe("organized");
  });

  it("half organized: a third in species folders, the rest in card dumps and loose", () => {
    const r = rng(7);
    const files: DetectInput[] = [];
    for (let i = 0; i < 300; i++) {
      const roll = r();
      const dir =
        roll < 0.35
          ? `Birds/${
              pick(
                r,
                SPECIES.filter((s) => s[0] === "Birds"),
              )[1]
            }`
          : roll < 0.7
            ? `DCIM/${pick(r, ["100NIKON", "101NIKON"])}`
            : pick(r, ["Unsorted", "", "Desktop"]);
      files.push({ path: `${dir ? `${dir}/` : ""}${img("jpg")}` });
    }
    const edit = layout(detectFolderLayout(files, lookup), "edit");
    expect(edit.verdict).toBe("partly");
    expect(edit.levels).toEqual(["group", "species"]);
  });

  it("dates with species folders inside only on the days someone got round to it", () => {
    const r = rng(8);
    const files: DetectInput[] = [];
    for (let i = 0; i < 400; i++) {
      const y = 2022 + Math.floor(r() * 3);
      const day = `${y}-${pad(1 + Math.floor(r() * 12))}-${pad(1 + Math.floor(r() * 28))}`;
      const [, common] = pick(r, SPECIES);
      const dir = r() < 0.65 ? `${y}/${day}/${common}` : `${y}/${day}`;
      files.push({ path: `${dir}/${img(r() < 0.5 ? "CR3" : "jpg")}` });
    }
    const edit = layout(detectFolderLayout(files, lookup), "edit");
    expect(edit.levels).toEqual(["year", "date", "species"]);
    expect(edit.verdict).toBe("organized");
  });

  it("year, month and day numbers, Lightroom style, with a few loose in the month", () => {
    const r = rng(9);
    const files: DetectInput[] = [];
    for (let i = 0; i < 300; i++) {
      const y = 2020 + Math.floor(r() * 4);
      const m = pad(1 + Math.floor(r() * 12));
      const dir = r() < 0.85 ? `${y}/${m}/${pad(1 + Math.floor(r() * 28))}` : `${y}/${m}`;
      files.push({ path: `${dir}/${img("NEF")}` });
    }
    const raw = layout(detectFolderLayout(files, lookup), "raw");
    expect(raw.levels).toEqual(["year", "month", "day"]);
    expect(raw.verdict).toBe("organized");
  });

  it("two habits side by side with no time split: says partly, not a confident answer", () => {
    const r = rng(10);
    const files: DetectInput[] = [];
    for (let i = 0; i < 300; i++) {
      const [group, common] = pick(r, SPECIES);
      const y = 2020 + Math.floor(r() * 4);
      const dir =
        r() < 0.5
          ? `${group}/${common}`
          : `${y}/${y}-${pad(1 + Math.floor(r() * 12))}-${pad(1 + Math.floor(r() * 28))}`;
      files.push({ path: `${dir}/${img("jpg")}`, year: y });
    }
    const edit = layout(detectFolderLayout(files, lookup), "edit");
    expect(edit.verdict).toBe("partly");
    expect(edit.since).toBeNull();
  });
});

describe("ruleLayoutFrom", () => {
  it("writes dates the way the folders already are", () => {
    expect(datePatternOf("2024-05-12")).toBe("YYYY-MM-DD");
    expect(datePatternOf("20240512")).toBe("YYYYMMDD");
    expect(datePatternOf("12.05.2024")).toBe("DD.MM.YYYY");
    expect(datePatternOf("05-13-2024")).toBe("MM-DD-YYYY");
    expect(datePatternOf("12 May 2024")).toBe("DD MMM YYYY");
    expect(datePatternOf("May")).toBe("MMM");
    expect(datePatternOf("September 2024")).toBe("MMMM YYYY");
    expect(datePatternOf("Kruger")).toBeNull();
  });

  it("turns a detected layout into filing levels", () => {
    const base: KindLayout = {
      kind: "raw",
      files: 10,
      verdict: "organized",
      levels: ["fixed:Wildlife", "year", "month", "day", "named", "species"],
      levelNames: ["Wildlife", "2024", "05", "12", "Kruger", "Lion"],
      topFolder: "RAW",
      subfolder: "Selects",
      coverage: 1,
      since: null,
      examples: [],
      notes: [],
    };
    expect(ruleLayoutFrom(base)).toEqual({
      layout: ["fixed:Wildlife", "year", "date:MM", "date:DD", "place", "species", "fixed:Selects"],
      topFolder: "RAW",
    });
    expect(
      ruleLayoutFrom({ ...base, levels: ["year", "date"], levelNames: ["2024", "2024-05-12 Kruger"], subfolder: null })
        .layout,
    ).toEqual(["year", "dateLabel:YYYY-MM-DD"]);
    expect(
      ruleLayoutFrom({ ...base, levels: ["trip", "month"], levelNames: ["2023 Kenya", "2023-08"], subfolder: null })
        .layout,
    ).toEqual(["dateLabel:YYYY", "month"]);
  });

  it("files a place folder that is also a species name with its sibling places", () => {
    const files: DetectInput[] = [];
    for (const place of ["Kenya", "Tanzania", "Botswana", "Lion", "South Africa"])
      for (let i = 0; i < 4; i++) files.push({ path: `${place}/Mammals/Leopard/${img("jpg")}` });
    const edit = layout(detectFolderLayout(files, lookup), "edit");
    expect(edit.levels).toEqual(["country", "group", "species"]);
    expect(edit.coverage).toBe(1);
  });

  it("reads one place named like an animal among other places as a place", () => {
    const files: DetectInput[] = [];
    for (const place of ["Churchill", "Kruger", "Yellowstone", "Cape May", "Leopard"])
      for (let i = 0; i < 4; i++) files.push({ path: `Trips/${place}/${img("jpg")}` });
    const edit = layout(detectFolderLayout(files, lookup), "edit");
    expect(edit.levels).toEqual(["fixed:Trips", "named"]);
    expect(edit.coverage).toBe(1);
  });

  it("reads a 20,000-file library quickly", () => {
    const r = rng(7);
    const files: DetectInput[] = [];
    for (let i = 0; i < 20000; i++) {
      const [group, common] = pick(r, SPECIES);
      files.push({ path: `${group}/${common}/${img(pick(r, ["jpg", "cr3"]))}` });
    }
    const started = performance.now();
    detectFolderLayout(files, lookup);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
