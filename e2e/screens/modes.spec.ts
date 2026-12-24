// The Library's General screens on the extreme seed with General photos added: the folder panel,
// the select bar, a General photo's menu, Move to Wildlife's species picker, the viewer, a mixed
// album, an event and General's filing settings, each theme and window size, into
// SCREENS_DIR/modes. Runs only for `npm run screens -- --pages=modes`, with SCREENS_MODES
// (default wildlife,general) the account's modes.
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { LOCAL_DATABASE_URL } from "../support/constants.js";
import { EXTREME_ACCOUNT, seedExtreme, seedGeneral } from "../support/extremeLibrary.js";
import { HEADERS } from "../support/library.js";
import { SIZES, THEMES } from "./pages.js";

const OUT = path.join(process.env.SCREENS_DIR ?? path.join("screens", "latest"), "modes");
const wanted = process.env.SCREENS_PAGES?.split(",").includes("modes");
test.skip(!wanted, "only with --pages=modes");
test.describe.configure({ mode: "serial" });

const modes = process.env.SCREENS_MODES?.split(",").filter(Boolean) ?? ["wildlife", "general"];
// Ids from the General seed: album 1 is mixed, trip 100000 the first event.
const MIXED_ALBUM = "e0000000-0007-4000-8000-000000000001";
const EVENT = "e0000000-0004-4000-8000-0000000186a0";

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name }).first().click({ timeout: 5_000 });

const SCENES: Array<{ name: string; path: string; open?: (page: Page) => Promise<unknown> }> = [
  { name: "library", path: "/gallery" },
  { name: "folders", path: "/gallery", open: (p) => button(p, "Folders") },
  {
    name: "select-more",
    path: "/gallery",
    open: async (p) => {
      await button(p, "Select");
      await p.locator("main img").first().click();
      await button(p, /^More$/);
    },
  },
  { name: "photo-menu", path: "/gallery", open: (p) => p.locator('main [aria-label="More options"]').first().click() },
  {
    name: "move-picker",
    path: "/gallery",
    open: async (p) => {
      await p.locator('main [aria-label="More options"]').first().click();
      await p.getByRole("menuitem", { name: "Move to Wildlife" }).click({ timeout: 5_000 });
    },
  },
  { name: "viewer", path: "/gallery", open: (p) => p.locator("main img").first().click() },
  { name: "mixed-album", path: `/albums/${MIXED_ALBUM}` },
  { name: "event", path: `/trips/${EVENT}` },
  { name: "filing-general", path: "/settings/library", open: (p) => button(p, /^General$/) },
];

test.beforeAll(async () => {
  test.setTimeout(300_000);
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? LOCAL_DATABASE_URL });
  await db.connect();
  try {
    await seedExtreme(db);
    await seedGeneral(db, modes);
  } finally {
    await db.end();
  }
});

for (const theme of THEMES) {
  for (const size of SIZES) {
    test(`${theme} ${size.width}`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: size, colorScheme: theme });
      await context.addInitScript((t) => localStorage.setItem("lifer-theme", t), theme);
      expect((await context.request.post("/api/auth/login", { headers: HEADERS, data: EXTREME_ACCOUNT })).ok()).toBe(
        true,
      );
      for (const scene of SCENES) {
        const page = await context.newPage();
        await page.goto(scene.path);
        await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
        // A scene whose control isn't on this width or mode is skipped, not failed.
        const opened = await (scene.open?.(page) ?? Promise.resolve())
          .then(() => true)
          .catch((e: Error) => (console.log(`${scene.name}: ${e.message.split("\n")[0]}`), false));
        if (opened) {
          await page.waitForTimeout(600);
          await page.screenshot({ path: path.join(OUT, `${scene.name}-${theme}-${size.width}.png`) });
        } else console.log(`skipped ${scene.name} ${theme} ${size.width}`);
        await page.close();
      }
      await context.close();
    });
  }
}
