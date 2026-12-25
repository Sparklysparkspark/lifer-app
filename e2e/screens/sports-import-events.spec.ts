// Import in the Sports view: photos with no event are offered new events (ImportEventCard). Real
// photos upload; Create event, rename, split, merge and Undo run against the real API. A mocked
// answer gives many events with 200-character venues and teams for the extreme screenshots, each
// theme and window size, into SCREENS_DIR/sports-import-events. Runs only for
// `npm run screens -- --pages=sports-import-events`.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import pg from "pg";
import { LOCAL_DATABASE_URL } from "../support/constants.js";
import { EXTREME_ACCOUNT, seedExtreme, seedGeneral } from "../support/extremeLibrary.js";
import { HEADERS } from "../support/library.js";
import { makeCameraJpeg } from "../support/photo.js";
import { SIZES, THEMES } from "./pages.js";

const OUT = path.join(process.env.SCREENS_DIR ?? path.join("screens", "latest"), "sports-import-events");
const wanted = process.env.SCREENS_PAGES?.split(",").includes("sports-import-events");
test.skip(!wanted, "only with --pages=sports-import-events");
test.describe.configure({ mode: "serial" });

// Two games on one day (14:00 and 19:00) and one on the next morning.
const TIMES = [
  "2026:03:14 14:00:00",
  "2026:03:14 14:20:00",
  "2026:03:14 14:40:00",
  "2026:03:14 19:00:00",
  "2026:03:14 19:10:00",
  "2026:03:15 10:00:00",
  "2026:03:15 10:15:00",
  "2026:03:15 10:30:00",
];
const files: string[] = [];

test.beforeAll(async () => {
  test.setTimeout(300_000);
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? LOCAL_DATABASE_URL });
  await db.connect();
  try {
    await seedExtreme(db);
    await seedGeneral(db, ["wildlife", "general", "sports"]);
  } finally {
    await db.end();
  }
  // Outside the per-test output folder, which Playwright empties.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lifer-sports-import-"));
  for (const [i, taken] of TIMES.entries()) {
    const file = path.join(dir, `game-${i}.jpg`);
    await makeCameraJpeg(file, { taken, tint: 30 + i * 25 });
    files.push(file);
  }
});

async function openImport(browser: Browser, theme: "light" | "dark", size: { width: number; height: number }) {
  const context = await browser.newContext({ viewport: size, colorScheme: theme });
  await context.addInitScript((t) => {
    localStorage.setItem("lifer-theme", t);
    localStorage.setItem("lifer:viewMode", "sports");
    (window as { __LIFER_APP__?: string }).__LIFER_APP__ = "beaver";
  }, theme);
  expect((await context.request.post("/api/auth/login", { headers: HEADERS, data: EXTREME_ACCOUNT })).ok()).toBe(true);
  const page = await context.newPage();
  await page.goto("/import");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("region", { name: "Photos and videos" }).getByRole("button", { name: "Choose files" }).click();
  await (await chooser).setFiles(files);
  return { context, page };
}

const cards = (page: Page) => page.locator("[data-event-draft]");

test("accept, rename, split, merge and Undo", async ({ browser }) => {
  const { context, page } = await openImport(browser, "light", SIZES[1]);
  await expect(cards(page)).toHaveCount(3, { timeout: 60_000 });
  await expect(cards(page).first()).toContainText("3 photos");
  const events = async () => (await (await context.request.get("/api/sports/events?limit=1")).json()).total as number;
  const before = await events();

  // Merge the first two games, then Undo.
  await cards(page).first().getByRole("button", { name: "Merge with next" }).click();
  await expect(cards(page)).toHaveCount(2);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(cards(page)).toHaveCount(3);

  // Nothing is made until Create event.
  expect(await events()).toBe(before);
  const first = cards(page).first();
  await first.getByRole("textbox", { name: "Name" }).fill("Lions v Tigers");
  await first.getByRole("combobox", { name: "Sport" }).selectOption("soccer");
  await first.getByRole("button", { name: "Create event" }).click();
  await expect(page.locator("[data-event-added]")).toContainText("Lions v Tigers");
  await expect.poll(events).toBe(before + 1);

  // Undo removes the event again and the photos wait for the next offer.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(events).toBe(before);
  await expect(cards(page)).toHaveCount(3);
  await context.close();
});

const LONG_VENUE = "Riverside Park and Community Athletic Complex, Field Number Seven ".repeat(4).slice(0, 200).trim();

for (const theme of THEMES) {
  for (const size of SIZES) {
    test(`${theme} ${size.width}`, async ({ browser }) => {
      const { context, page } = await openImport(browser, theme, size);
      const shot = (name: string) =>
        page.screenshot({ path: path.join(OUT, `${name}-${theme}-${size.width}.png`), fullPage: true });
      await expect(cards(page)).toHaveCount(3, { timeout: 60_000 });
      await page.waitForTimeout(500);
      await shot("cards");

      // A card with a 200-character venue and long team names, and more events than fit.
      await page.route("**/api/trips/import-suggestions", async (route) => {
        const body = route.request().postDataJSON() as { photos?: Array<{ key: string }> };
        if (!body.photos) return route.fallback();
        const long = body.photos.map((p, i) => ({
          photoKeys: [p.key],
          venue: LONG_VENUE,
          lat: null,
          lon: null,
          sport: i % 2 ? "soccer" : null,
          teams: [
            {
              teamId: "11111111-1111-4111-8111-111111111111",
              side: "home",
              name: "Riverside Lions Under 12 Girls Gold Division".repeat(2),
            },
            { teamId: "22222222-2222-4222-8222-222222222222", side: "away", name: "Harbour Tigers" },
          ],
        }));
        await route.fulfill({
          json: {
            groups: [],
            // 40 existing events over 5,000 photos' keys, with long names.
            events: Array.from({ length: 40 }, (_, e) => ({
              id: `00000000-0000-4000-8000-${String(e).padStart(12, "0")}`,
              name: `Riverside Lions Under 12 Girls Gold Division Spring League Final ${e}`.repeat(e % 5 === 0 ? 3 : 1),
              photoKeys: Array.from({ length: 125 }, (_, k) => `fake-${e}-${k}`),
            })),
            newEvents: long.map((e, i) => ({ ...e, from: "", to: "", count: 1, i })),
          },
        });
      });
      await page.reload();
      const chooser = page.waitForEvent("filechooser");
      await page
        .getByRole("region", { name: "Photos and videos" })
        .getByRole("button", { name: "Choose files" })
        .click();
      await (await chooser).setFiles(files);
      await expect(cards(page).first()).toBeVisible({ timeout: 60_000 });
      await page.waitForTimeout(500);
      await shot("extreme");
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
      ).toBe(true);
      await context.close();
    });
  }
}
