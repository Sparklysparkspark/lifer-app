// The desktop shell with activity in the sidebar, the iNaturalist Completed tab and its viewer, the
// Lightroom page and iNaturalist's sign-in return page, into SCREENS_DIR/desktop-chrome.
// Runs only for `npm run screens -- --pages=desktop-chrome`.
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import pg from "pg";
import { CALLBACK_PAGE_CSP, callbackPage } from "../../apps/api/src/inaturalist/callbackPage.js";
import { LOCAL_DATABASE_URL } from "../support/constants.js";
import { EXTREME_ACCOUNT, seedSparse } from "../support/extremeLibrary.js";
import { HEADERS } from "../support/library.js";
import { THEMES } from "./pages.js";

const OUT = path.join(process.env.SCREENS_DIR ?? path.join("screens", "latest"), "desktop-chrome");
const wanted = process.env.SCREENS_PAGES?.split(",").includes("desktop-chrome");
test.skip(!wanted, "only with --pages=desktop-chrome");
test.describe.configure({ mode: "serial" });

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

async function desktop(context: BrowserContext, theme: string) {
  await context.addInitScript((t) => localStorage.setItem("lifer-theme", t), theme);
  await context.addInitScript(() => {
    const win = window as unknown as Record<string, unknown>;
    win.__LIFER_PLATFORM__ = "darwin";
    win.__TAURI__ = { core: { invoke: async () => null } };
    win.liferSetup = { getConfig: async () => ({ mode: "local" }) };
  });
  expect((await context.request.post("/api/auth/login", { headers: HEADERS, data: EXTREME_ACCOUNT })).ok()).toBe(true);
}

// How far the window scrolls past the bottom of the app: any amount shows an empty strip.
const pastShell = (page: Page) =>
  page.evaluate(() => {
    const shell = document.querySelector(".app-shell")!;
    window.scrollTo(0, document.documentElement.scrollHeight);
    return Math.round(window.scrollY + window.innerHeight - shell.getBoundingClientRect().bottom - window.scrollY);
  });

for (const theme of THEMES) {
  for (const size of [
    { width: 1024, height: 560 },
    { width: 1440, height: 900 },
  ]) {
    test(`${theme} ${size.width}`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: size, colorScheme: theme });
      await desktop(context, theme);
      const gallery = await (await context.request.get("/api/gallery?limit=1")).json();
      const item = gallery.items[0];
      const observation = {
        observationId: "1",
        speciesId: item.speciesId,
        scientificName: "Species extremely longus nominatus",
        commonName: "A bird with a very long common name for checking how the card wraps",
        currentPhotoId: item.photoId,
        createdAt: "2026-05-01T00:00:00Z",
        confirmedAt: "2026-05-02T00:00:00Z",
        url: "https://www.inaturalist.org/observations/1",
        editUrl: "https://www.inaturalist.org/observations/1/edit",
        photoCount: 1,
        observedAt: "2026-04-30T00:00:00Z",
        latestAt: null,
        photoIds: [item.photoId],
        sentLocation: true,
        dateFromInat: false,
      };
      const lists: Record<string, object> = {
        status: { available: true, connected: true, username: "a_very_long_inaturalist_username_for_layout_checks" },
        import: { clusters: [], totalCount: 0, ignoredCount: 0 },
        pending: { observations: [] },
        completed: { observations: [observation] },
        matches: { running: false, matches: [] },
      };
      for (const [list, json] of Object.entries(lists))
        await context.route(`**/api/inaturalist/${list}*`, (route) => route.fulfill({ json }));
      const page = await context.newPage();
      const shot = async (name: string) => {
        await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete));
        await page.screenshot({ path: path.join(OUT, `${name}-${theme}-${size.width}.png`) });
      };

      await page.goto("/inaturalist");
      await page.getByRole("button", { name: /^Completed/ }).click();
      await page.getByText(observation.commonName).first().waitFor();
      await page.waitForTimeout(400);
      expect(await pastShell(page)).toBeLessThanOrEqual(0);
      // Scrolled to the very bottom, the sidebar still starts at the window's top.
      expect((await page.locator("aside").boundingBox())!.y).toBeGreaterThan(-1);
      await page.evaluate(() => window.scrollTo(0, 0));
      await shot("inaturalist-completed");

      // A card's photo opens the Gallery's viewer, with the library's controls on a photo that is yours.
      await page.locator("main li img").first().click();
      await page
        .getByRole("dialog", { name: "Photo viewer" })
        .getByRole("button", { name: "Correct the ID" })
        .waitFor();
      await page.waitForTimeout(600);
      await shot("inaturalist-viewer");
      await page.keyboard.press("Escape");

      // The desktop app's version of the page, where the catalogue can be picked.
      await context.route("**/api/settings", async (route) => {
        const json = await (await route.fetch()).json();
        await route.fulfill({ json: { ...json, deploymentMode: "desktop" } });
      });
      await page.goto("/import/lightroom");
      await page.getByRole("heading", { name: "Lightroom Classic catalogue" }).waitFor();
      await page.waitForTimeout(400);
      await shot("lightroom");

      await page.goto("/api/inaturalist/callback?error=access_denied");
      await shot("callback-failed");
      // Success needs iNaturalist's real token exchange, so the same page is served directly.
      await context.route("**/api/inaturalist/callback?code=*", (route) =>
        route.fulfill({
          contentType: "text/html",
          headers: { "content-security-policy": CALLBACK_PAGE_CSP },
          body: callbackPage(
            true,
            "Connected to iNaturalist",
            "Connected as <strong>a_very_long_inaturalist_username_for_layout_checks</strong>. You can close this window and return to Lifer.",
          ),
        }),
      );
      await page.goto("/api/inaturalist/callback?code=x&state=y");
      await shot("callback-connected");
      await context.close();
    });
  }
}
