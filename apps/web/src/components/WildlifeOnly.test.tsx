// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mode } from "@lifer/shared";
import { SPECIES_DOWNLOADS_PATH } from "../lib/speciesDownloads";

let modes: Mode[] = ["wildlife"];
vi.mock("../hooks/useSettings", () => ({ useSettings: () => ({ settings: { modes }, error: null }) }));
vi.mock("../hooks/useModes", () => ({ useModes: () => modes }));

const { default: WildlifeOnly } = await import("./WildlifeOnly");

// The routes App wraps in WildlifeOnly, read from its source so a new or dropped one shows here.
const wrapped = [
  ...readFileSync(join(__dirname, "../App.tsx"), "utf8").matchAll(
    /path=(?:"([^"]+)"|\{(\w+)\})\s*element=\{\s*<WildlifeOnly>/g,
  ),
].map(([, literal, name]) => literal ?? { SPECIES_DOWNLOADS_PATH }[name]!);

const sample = (pattern: string) => pattern.replace(/:\w+/g, "x1");

function renderAt(pattern: string) {
  return render(
    <MemoryRouter initialEntries={[sample(pattern)]}>
      <Routes>
        <Route path="/" element={<p>Home</p>} />
        <Route
          path={pattern}
          element={
            <WildlifeOnly>
              <p>Species page</p>
            </WildlifeOnly>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(cleanup);

describe("WildlifeOnly routes", () => {
  it("wraps every species page", () => {
    expect(wrapped).toEqual([
      "/species/:id",
      "/region/:id",
      SPECIES_DOWNLOADS_PATH,
      "/inaturalist",
      "/archived",
      "/hidden-species",
      "/sensitive-species",
      "/year-in-review",
      "/explore",
    ]);
  });

  it.each(wrapped)("%s goes Home with Wildlife off", (pattern) => {
    modes = ["general"];
    renderAt(pattern);
    expect(screen.getByText("Home")).toBeTruthy();
    expect(screen.queryByText("Species page")).toBeNull();
  });

  it.each(wrapped)("%s shows with Wildlife on", (pattern) => {
    modes = ["wildlife", "general"];
    renderAt(pattern);
    expect(screen.getByText("Species page")).toBeTruthy();
  });
});
