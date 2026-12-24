// Every route file that narrows by the view must have its GET paths in VIEW_MODE_PATHS, or the
// switcher's `?mode=` never reaches it (and the client never sends it).
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isViewModePath } from "@lifer/shared";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(full);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") && !e.name.endsWith(".d.ts") ? [full] : [];
  });
}

describe("VIEW_MODE_PATHS", () => {
  it("covers every GET route in a file that reads the view", () => {
    const missing: string[] = [];
    let files = 0;
    for (const file of sourceFiles(SRC)) {
      const text = readFileSync(file, "utf8");
      if (!text.includes("viewModes(request")) continue;
      files++;
      for (const [, route] of text.matchAll(/app\.get\(\s*"([^"]+)"/g))
        if (!isViewModePath(route)) missing.push(`${path.relative(SRC, file)} ${route}`);
    }
    expect(files).toBeGreaterThan(5);
    expect(missing).toEqual([]);
  });
});
