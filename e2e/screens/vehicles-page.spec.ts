// Beaver with Vehicles on, on the extreme seed plus 60,000 vehicle photos (300 car numbers over
// 40 events, 120-character model and 200-character event names): the Vehicles page in its states, Settings >
// Vehicles, the first-run Vehicles step, Move to <mode> menus and Review's "Possibly vehicles",
// each theme and window size, into SCREENS_DIR/vehicles-page. Runs only for
// `npm run screens -- --pages=vehicles-page`.
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { LOCAL_DATABASE_URL } from "../support/constants.js";
import { EXTREME_ACCOUNT, seedExtreme, seedGeneral, writeSharedImages } from "../support/extremeLibrary.js";
import { HEADERS } from "../support/library.js";
import { SIZES, THEMES } from "./pages.js";

const OUT = path.join(process.env.SCREENS_DIR ?? path.join("screens", "latest"), "vehicles-page");
const wanted = process.env.SCREENS_PAGES?.split(",").includes("vehicles-page");
test.skip(!wanted, "only with --pages=vehicles-page");
test.describe.configure({ mode: "serial" });

// The longest name the catalog takes.
const LONG_MODEL = "Extraordinarily Long Custom Build ".repeat(4).slice(0, 120).trim();
const LONG_EVENT = "Silverstone Trackday 2026 Extraordinarily Long Event Name ".repeat(4).slice(0, 200).trim();
const PHOTOS = 60_000;
const dbClient = () => new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? LOCAL_DATABASE_URL });

test.beforeAll(async () => {
  test.setTimeout(600_000);
  const db = dbClient();
  await db.connect();
  try {
    await seedExtreme(db);
    await seedGeneral(db, ["wildlife", "vehicles", "general"]);
    const files = await writeSharedImages();
    const user = (await db.query<{ id: string }>("SELECT id FROM users WHERE email = $1", [EXTREME_ACCOUNT.email]))
      .rows[0].id;
    const sub = async (name: string, parent: string) =>
      (
        await db.query<{ id: string }>(
          `SELECT s.id FROM vehicle_subjects s JOIN vehicle_subjects p ON p.id = s.parent_id
            WHERE s.name = $1 AND p.name = $2 AND s.owner_user_id IS NULL`,
          [name, parent],
        )
      ).rows[0].id;
    const own = (
      await db.query<{ id: string }>(
        `INSERT INTO vehicle_subjects (kind, parent_id, level, name, source, owner_user_id)
         SELECT 'car', id, 'model', $1, 'user', $2 FROM vehicle_subjects WHERE name = 'Porsche' AND owner_user_id IS NULL
         RETURNING id`,
        [LONG_MODEL, user],
      )
    ).rows[0].id;
    const subjects = [
      await sub("911", "Porsche"),
      await sub("A320neo", "A320 family"),
      await sub("Taycan", "Porsche"),
      own,
    ];
    const ids = (
      await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, fingerprint, taken_at, tags)
         SELECT $1, 'vehicles', 'screens-vehicle-' || i, TIMESTAMPTZ '2030-06-01 10:00+00' - i * INTERVAL '10 minutes',
                ARRAY['Car|' || (i % 300 + 1),
                      'Event|' || CASE WHEN i % 40 = 7 THEN $3 ELSE 'Harbour Trackday ' || (i % 40) END]
           FROM generate_series(0, $2::int - 1) i RETURNING id`,
        [user, PHOTOS, LONG_EVENT],
      )
    ).rows.map((r) => r.id);
    await db.query(
      `INSERT INTO photos (capture_id, display_path, thumb_path, width, height, kind)
       SELECT id, $2, $3, 480, 320, 'image' FROM unnest($1::uuid[]) id`,
      [ids, files.display, files.thumb],
    );
    await db.query(
      `UPDATE captures_all c SET current_photo_id = p.id FROM photos p WHERE p.capture_id = c.id AND c.id = ANY($1)`,
      [ids],
    );
    await db.query(
      `INSERT INTO capture_vehicle_subjects (capture_id, subject_id, state, source)
       SELECT id, ($2::uuid[])[n % 4 + 1], CASE WHEN n % 3 = 0 THEN 'confirmed' ELSE 'suggested' END, 'folder'
         FROM unnest($1::uuid[]) WITH ORDINALITY AS t(id, n)`,
      [ids, subjects],
    );
    // A finished library scan that found 120 General photos, for Review.
    await db.query(
      `INSERT INTO vehicle_scan_results (capture_id, user_id, embedding_computed_at, kind, share)
       SELECT id, user_id, now(), CASE WHEN row_number() OVER () % 4 = 0 THEN 'boat' ELSE 'car' END, 0.5
         FROM captures_all WHERE user_id = $1 AND domain = 'general' LIMIT 120`,
      [user],
    );
    await db.query(
      `INSERT INTO vehicle_scans (user_id, finished_at) VALUES ($1, now()) ON CONFLICT (user_id) DO NOTHING`,
      [user],
    );
  } finally {
    await db.end();
  }
});

async function open(page: Page, url: string) {
  await page.goto(url);
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
  await page.waitForTimeout(500);
}

for (const theme of THEMES) {
  for (const size of SIZES) {
    test(`${theme} ${size.width}`, async ({ browser }) => {
      test.setTimeout(300_000);
      const context = await browser.newContext({ viewport: size, colorScheme: theme });
      await context.addInitScript((t) => {
        localStorage.setItem("lifer-theme", t);
        (window as { __LIFER_APP__?: string }).__LIFER_APP__ = "beaver";
        localStorage.setItem("lifer:viewMode", "vehicles");
      }, theme);
      expect((await context.request.post("/api/auth/login", { headers: HEADERS, data: EXTREME_ACCOUNT })).ok()).toBe(
        true,
      );
      const page = await context.newPage();
      const shot = (name: string) => page.screenshot({ path: path.join(OUT, `${name}-${theme}-${size.width}.png`) });

      // The Vehicles page.
      await open(page, "/vehicles?by=make&then=model");
      await shot("page-make-model");
      await open(page, "/vehicles?by=facet%3ACar&then=facet%3AEvent");
      await shot("page-car-numbers");
      await page.getByPlaceholder("Filter Car number").fill("29");
      await page.waitForTimeout(300);
      await shot("page-group-filter");
      await open(page, `/vehicles?by=model&then=facet%3AEvent&g=`);
      const longGroup = page.getByRole("link", { name: new RegExp(LONG_MODEL.slice(0, 40)) });
      await longGroup.click();
      await page.waitForTimeout(800);
      await shot("page-long-names");
      await open(page, "/vehicles?by=facet%3ARegistration&then=make");
      await shot("page-no-axis-data");
      await open(page, "/vehicles?by=make&then=model&q=zzzz");
      await shot("page-no-match");
      await open(page, "/vehicles?by=make&then=model");
      await page.getByRole("button", { name: "Select", exact: true }).click();
      await page.locator("main img").nth(0).click();
      await page.locator("main img").nth(1).click();
      await page.waitForTimeout(300);
      await shot("page-selection");
      // Narrow, the bar's actions fold into More.
      const identify = page.getByRole("button", { name: "Identify…" });
      if (!(await identify.isVisible())) {
        await page.getByRole("button", { name: "More", exact: true }).click();
        await page.waitForTimeout(300);
        await shot("page-selection-menu");
        await page.getByRole("menuitem", { name: "Identify…" }).click();
      } else {
        await page.getByRole("button", { name: "More", exact: true }).click();
        await page.waitForTimeout(300);
        await shot("page-selection-menu");
        await page.keyboard.press("Escape");
        await identify.click();
      }
      await page.waitForTimeout(300);
      await shot("page-identify");
      await page.keyboard.press("Escape");

      // Settings > Vehicles (MOD6-09).
      await open(page, "/settings/vehicles");
      await shot("settings-vehicles");
      await open(page, "/settings/modes");
      await shot("settings-modes");

      // Move to <mode> (MOD6-10): a General photo's menu with three modes on, and the selection bar's.
      await open(page, "/gallery?mode=general");
      await page.locator("main img").first().click({ button: "right" });
      await page.waitForTimeout(300);
      await shot("move-photo-menu");
      const moveTo = page.getByRole("menuitem", { name: /Move to/ }).first();
      if (await moveTo.isVisible()) {
        await moveTo.hover();
        await page.waitForTimeout(300);
        await shot("move-photo-submenu");
      }
      await page.keyboard.press("Escape");

      // Review's "Possibly vehicles" (MOD6-11).
      await open(page, "/review");
      const section = page.getByRole("heading", { name: /Possibly vehicles/ });
      if (await section.isVisible()) await section.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await shot("review-possibly-vehicles");
      await context.close();
    });
  }
}

// Last, as it changes the account: the first run's Vehicles step, then no vehicle photos.
test("first run and empty states", async ({ browser }) => {
  test.setTimeout(300_000);
  const db = dbClient();
  await db.connect();
  try {
    for (const theme of THEMES) {
      for (const size of SIZES) {
        await db.query(`UPDATE users SET modes_changed_at = NULL WHERE email = $1`, [EXTREME_ACCOUNT.email]);
        const context = await browser.newContext({ viewport: size, colorScheme: theme });
        await context.addInitScript((t) => {
          localStorage.setItem("lifer-theme", t);
          (window as { __LIFER_APP__?: string }).__LIFER_APP__ = "beaver";
        }, theme);
        await context.request.post("/api/auth/login", { headers: HEADERS, data: EXTREME_ACCOUNT });
        const page = await context.newPage();
        const shot = (name: string) => page.screenshot({ path: path.join(OUT, `${name}-${theme}-${size.width}.png`) });
        await open(page, "/");
        await expect(page.getByRole("heading", { name: "What do you photograph?" })).toBeVisible();
        for (const box of await page.getByRole("checkbox").all()) if (await box.isChecked()) await box.uncheck();
        await page.getByRole("checkbox", { name: /Vehicles/ }).check();
        await page.getByRole("checkbox", { name: /General/ }).check();
        await shot("first-run-modes");
        await page.getByRole("button", { name: "Continue" }).click();
        await page.waitForTimeout(500);
        await shot("first-run-vehicles");
        await context.close();
      }
    }
    await db.query(
      `UPDATE users SET modes_changed_at = now(), modes = '{wildlife,vehicles,general}' WHERE email = $1`,
      [EXTREME_ACCOUNT.email],
    );
    await db.query(`UPDATE captures_all SET domain = 'general' WHERE domain = 'vehicles'`);
    for (const theme of THEMES) {
      for (const size of SIZES) {
        const context = await browser.newContext({ viewport: size, colorScheme: theme });
        await context.addInitScript((t) => {
          localStorage.setItem("lifer-theme", t);
          (window as { __LIFER_APP__?: string }).__LIFER_APP__ = "beaver";
        }, theme);
        await context.request.post("/api/auth/login", { headers: HEADERS, data: EXTREME_ACCOUNT });
        const page = await context.newPage();
        await open(page, "/vehicles");
        await page.screenshot({ path: path.join(OUT, `page-empty-${theme}-${size.width}.png`) });
        await context.close();
      }
    }
  } finally {
    await db.end();
  }
});
