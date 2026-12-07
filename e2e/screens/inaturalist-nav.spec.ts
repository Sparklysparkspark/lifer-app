// The iNaturalist sidebar item and page, signed out and signed in (a very long username), in the
// desktop shell, into SCREENS_DIR/inaturalist. Runs only for `npm run screens -- --pages=inaturalist`.
import path from "node:path";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { LOCAL_DATABASE_URL } from "../support/constants.js";
import { EXTREME_ACCOUNT, seedSparse } from "../support/extremeLibrary.js";
import { HEADERS } from "../support/library.js";
import { THEMES } from "./pages.js";

const OUT = process.env.SCREENS_DIR ?? path.join("screens", "latest");
const wanted = process.env.SCREENS_PAGES?.split(",").includes("inaturalist");
test.skip(!wanted, "only with --pages=inaturalist");
test.describe.configure({ mode: "serial" });

const SCENES = [
  { name: "signed-out", status: { available: true, connected: false, username: null } },
  {
    name: "signed-in",
    status: { available: true, connected: true, username: "a_very_long_inaturalist_username_for_layout_checks" },
  },
  // iNaturalist turned the saved sign-in away: the page and Settings ask for a fresh one.
  {
    name: "sign-in-lost",
    status: {
      available: true,
      connected: true,
      username: "a_very_long_inaturalist_username_for_layout_checks",
      signInLost: true,
    },
  },
];
const SIZES = [
  { width: 1024, height: 700 },
  { width: 2560, height: 1440 },
];
const emptyLists: Record<string, object> = {
  import: { clusters: [], totalCount: 0, ignoredCount: 0 },
  pending: { observations: [] },
  completed: { observations: [] },
  matches: { running: false, matches: [] },
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? LOCAL_DATABASE_URL });
  await db.connect();
  try {
    await seedSparse(db, { items: 1 });
  } finally {
    await db.end();
  }
});

for (const theme of THEMES) {
  for (const scene of SCENES) {
    for (const size of SIZES) {
      test(`${scene.name} ${theme} ${size.width}`, async ({ browser }) => {
        const context = await browser.newContext({ viewport: size, colorScheme: theme });
        await context.addInitScript((t) => localStorage.setItem("lifer-theme", t), theme);
        await context.addInitScript(() => {
          const win = window as unknown as Record<string, unknown>;
          win.__LIFER_PLATFORM__ = "darwin";
          win.__TAURI__ = { core: { invoke: async () => null } };
          win.liferSetup = { getConfig: async () => ({ mode: "local" }) };
        });
        expect((await context.request.post("/api/auth/login", { headers: HEADERS, data: EXTREME_ACCOUNT })).ok()).toBe(
          true,
        );
        await context.route("**/api/inaturalist/status", (route) => route.fulfill({ json: scene.status }));
        for (const [list, json] of Object.entries(emptyLists))
          await context.route(`**/api/inaturalist/${list}*`, (route) => route.fulfill({ json }));
        const page = await context.newPage();
        await page.goto("/inaturalist");
        await page.getByRole("link", { name: "iNaturalist" }).first().waitFor();
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(OUT, "inaturalist", `${scene.name}-${theme}-${size.width}.png`) });
        await page.goto("/settings/integrations");
        await page.getByText("iNaturalist account").waitFor();
        await page.waitForTimeout(500);
        await page.screenshot({
          path: path.join(OUT, "inaturalist", `settings-${scene.name}-${theme}-${size.width}.png`),
        });
        await context.close();
      });
    }
  }
}
