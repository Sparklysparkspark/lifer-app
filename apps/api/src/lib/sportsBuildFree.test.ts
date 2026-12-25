import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// Sports code checks the mode, never the build, so a branded Sports build needs no Sports change.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const SPORTS_DIRS = ["apps/web/src/pages/sports", "apps/api/src/sports"];

it("no Sports file asks which build it is", () => {
  const offenders = SPORTS_DIRS.flatMap((dir) => {
    const abs = path.join(repo, dir);
    if (!existsSync(abs)) return [];
    return readdirSync(abs, { recursive: true, encoding: "utf8" })
      .filter((f) => /\.(ts|tsx)$/.test(f) && /\bappBuild\s*\(/.test(readFileSync(path.join(abs, f), "utf8")))
      .map((f) => path.join(dir, f));
  });
  expect(offenders).toEqual([]);
});
