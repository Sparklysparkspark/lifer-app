import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bestLevel, proposeLayout, readFolderTree, type Branch, type Proposal } from "./layoutMatch.js";
import { makeReferenceTree } from "./__fixtures__/referenceTree.js";

const noPlaces = async () => new Set<string>();
const match = async (root: string): Promise<Proposal> => {
  const { tree, sampled } = await readFolderTree(root);
  return proposeLayout(tree, sampled, noPlaces);
};

describe("layout matcher", () => {
  let root = "";
  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "lifer-layout-match-"));
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  it("reads the reference library as events, trips and by date, leaving Other alone", async () => {
    const dir = path.join(root, "reference");
    await makeReferenceTree(dir);
    const p = await match(dir);
    expect(p.found).toBe(true);
    const by: Record<string, Branch> = Object.fromEntries(p.branches.map((b) => [b.category, b]));
    expect(Object.keys(by).sort()).toEqual(["Family Events", "Family Trips", "Miscellaneous Photos by Year"]);

    const events = by["Family Events"];
    expect(events.kind).toBe("event");
    expect(events.levels.map((l) => [l.template, l.fit, l.total])).toEqual([["{words} {year}", 44, 45]]);
    expect(events.levels[0].misfits).toEqual(["Family Events/Party Leftovers"]);
    expect(events.ruleLevels).toEqual(["fixed:Family Events", "name:{event} {year}"]);
    expect(events.named).toHaveLength(44);

    const trips = by["Family Trips"];
    expect(trips.kind).toBe("trip");
    expect(trips.levels.map((l) => l.template)).toEqual(["{words} {year}"]);
    expect(trips.levels[0].confidence).toBe(1);
    expect(trips.ruleLevels).toEqual(["fixed:Family Trips", "name:{trip} {year}"]);
    expect(trips.named).toContainEqual({
      path: "Family Trips/Portugal - Lisbon:Sintra 2018",
      name: "Portugal - Lisbon:Sintra 2018",
      kind: "trip",
      year: 2018,
    });
    expect(p.leftAlone).toContain("Family Trips/Archive");
    expect(p.leftAlone).toContain("Family Trips/Chile - Patagonia 2017/Landscapes");

    const byDate = by["Miscellaneous Photos by Year"];
    expect(byDate.kind).toBe("date");
    expect(byDate.levels.map((l) => l.pattern)).toEqual(["{year} Miscellaneous", "{month short} {year}"]);
    expect(byDate.levels[1].misfits.sort()).toEqual([
      "Miscellaneous Photos by Year/2001 Miscellaneous/2001 Lake Cabin",
      "Miscellaneous Photos by Year/2001 Miscellaneous/School Fair",
    ]);
    expect(p.leftAlone).toContain("Miscellaneous Photos by Year/2001 Miscellaneous/Archive");
    expect(byDate.examples[0]).toBe("Miscellaneous Photos by Year/2001 Miscellaneous/Mar 2001");
    expect(byDate.named).toEqual([]);

    expect(p.leftAlone).toContain("Other");
    expect(p.branches.every((b) => b.examples.length === 3)).toBe(true);
  });

  it("reads year folders of dated day folders as the By year and date layout", async () => {
    const dir = path.join(root, "years");
    for (const year of [2019, 2020, 2021, 2022])
      for (const day of ["01-12 Snow Day", "06-20 Lake Trip", "11-28 Thanksgiving"])
        await mkdir(path.join(dir, String(year), `${year}-${day}`), { recursive: true });
    await mkdir(path.join(dir, "Scans"), { recursive: true });
    const p = await match(dir);
    expect(p.branches).toHaveLength(1);
    const [branch] = p.branches;
    expect(branch).toMatchObject({ category: null, kind: "date" });
    expect(branch.ruleLevels).toEqual(["name:{year}", "name:{date} {trip or place}"]);
    expect(branch.levels[1]).toMatchObject({ fit: 12, total: 12 });
    expect(branch.levels[0].misfits).toEqual(["Scans"]);
    expect(p.leftAlone).toEqual([]);
  });

  it("gives the honest no-pattern answer for a flat folder of camera folders", async () => {
    const dir = path.join(root, "camera");
    for (let i = 0; i < 3000; i++) await mkdir(path.join(dir, `${100 + i}CANON`), { recursive: true });
    const p = await match(dir);
    expect(p).toMatchObject({ found: false, branches: [], foldersPerLevel: [3000] });
  });

  it("samples a level of 10,000 folders instead of refusing it", async () => {
    const dir = path.join(root, "many");
    await Promise.all(
      Array.from({ length: 10_000 }, (_, i) =>
        mkdir(path.join(dir, `Outing ${i} ${1900 + (i % 120)}`), { recursive: true }),
      ),
    );
    const p = await match(dir);
    expect(p.sampled).toBe(true);
    expect(p.foldersPerLevel).toEqual([10_000]);
    expect(p.branches[0].levels[0]).toMatchObject({ template: "{words} {year}", fit: 2000, total: 2000 });
  }, 60_000);

  it("reads mixed month forms, long names and a ':'", () => {
    const long = `${"Long Weekend ".repeat(19)}2019`;
    expect(long.length).toBeGreaterThan(250);
    expect(bestLevel(["Jan 2001", "Jan. 2001", "January 2001", "Sept 2001"])).toMatchObject({
      template: "{month short} {year}",
      fit: 4,
    });
    expect(bestLevel(["July 2001", "June 2001", "Mar 2001"])?.pattern).toBe("{month name} {year}");
    expect(bestLevel([long, "Lisbon:Sintra 2018", "Rome 2014"])).toMatchObject({ template: "{words} {year}", fit: 3 });
  });

  it("says a missing folder is missing", async () => {
    await expect(readFolderTree(path.join(root, "gone"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
