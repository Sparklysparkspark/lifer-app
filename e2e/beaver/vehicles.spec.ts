// Beaver with General, then Vehicles turned on in Settings > Modes: the switcher shows it in slate
// blue in both themes, the Vehicles page groups by make then model, searches, opens and confirms a
// photo, and Back restores the grouping and the scroll. Turning Vehicles off hides the page.
import pg from "pg";
import { startBeaverFirstRun } from "../support/beaverFirstRun.js";
import { ACCOUNT, LOCAL_DATABASE_URL } from "../support/constants.js";
import { writeSharedImages } from "../support/extremeLibrary.js";
import { expect, test } from "../support/test.js";
import type { Page } from "@playwright/test";

const SLATE = { light: "#4a6a8a", dark: "#4e6d8c" };

/** 240 Porsche 911s, 60 Taycans and 100 Airbus A320neos, each named by its folder or keywords. */
async function seedVehicles(): Promise<void> {
  const files = await writeSharedImages();
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? LOCAL_DATABASE_URL });
  await db.connect();
  try {
    const user = (await db.query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [ACCOUNT.email])).rows[0].id;
    const subject = async (name: string, parent: string) =>
      (
        await db.query<{ id: string }>(
          `SELECT s.id FROM vehicle_subjects s JOIN vehicle_subjects p ON p.id = s.parent_id
            WHERE s.name = $1 AND p.name = $2 AND s.owner_user_id IS NULL`,
          [name, parent],
        )
      ).rows[0].id;
    const [p911, taycan, a320] = [
      await subject("911", "Porsche"),
      await subject("Taycan", "Porsche"),
      await subject("A320neo", "A320 family"),
    ];
    const captures = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, domain, fingerprint, taken_at)
       SELECT $1, 'vehicles', 'beaver-vehicle-' || i, TIMESTAMPTZ '2026-06-01 10:00+00' - i * INTERVAL '1 hour'
         FROM generate_series(0, 399) i RETURNING id`,
      [user],
    );
    const ids = captures.rows.map((r) => r.id);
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
       SELECT id, CASE WHEN n <= 240 THEN $2::uuid WHEN n <= 300 THEN $3::uuid ELSE $4::uuid END, 'suggested',
              CASE WHEN n <= 300 THEN 'folder' ELSE 'keyword' END
         FROM unnest($1::uuid[]) WITH ORDINALITY AS t(id, n)`,
      [ids, p911, taycan, a320],
    );
  } finally {
    await db.end();
  }
}

const accent = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim());

test("Vehicles turns on, groups, searches, confirms, keeps its place on Back, and turns off", async ({ page }) => {
  await startBeaverFirstRun(page);
  await page.getByRole("checkbox", { name: /General/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Open my library" }).click();
  await expect(page).toHaveURL(/\/gallery/);
  await seedVehicles();

  // On in Settings > Modes.
  await page.goto("/settings/modes");
  await page.getByRole("switch", { name: "Vehicles" }).click();
  await expect(page.getByRole("switch", { name: "Vehicles" })).toBeChecked();
  expect((await (await page.request.get("/api/settings")).json()).modes).toEqual(["general", "vehicles"]);

  // The switcher offers it, in slate blue in both themes.
  const view = page.getByRole("group", { name: "View" });
  await view.getByRole("button", { name: "Vehicles" }).click();
  await expect.poll(() => accent(page)).toBe(SLATE.light);
  await page.getByRole("link", { name: "Vehicles", exact: true }).first().click();
  await expect(page).toHaveURL(/\/vehicles/);
  await page.evaluate(() => localStorage.setItem("lifer-theme", "dark"));
  await page.reload();
  await expect.poll(() => accent(page)).toBe(SLATE.dark);
  await page.evaluate(() => localStorage.setItem("lifer-theme", "light"));
  await page.reload();

  // Group by make, then model.
  await page.getByRole("combobox", { name: "Group by" }).selectOption("make");
  await page.getByRole("combobox", { name: "Then by" }).selectOption("model");
  const groups = page.getByRole("navigation", { name: "Groups by Make" });
  await expect(groups.getByRole("link", { name: /Porsche\s*300/ })).toBeVisible();
  await expect(groups.getByRole("link", { name: /Airbus\s*100/ })).toBeVisible();

  // Search finds only the 911s.
  const search = page.getByLabel("Search vehicles");
  await search.fill("Porsche 911");
  await expect(groups.getByRole("link", { name: /All vehicles\s*240/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Porsche Taycan" })).toHaveCount(0);
  await search.fill("");
  await expect(groups.getByRole("link", { name: /All vehicles\s*400/ })).toBeVisible();

  // Into Porsche, down the page, open a photo and confirm it.
  await groups.getByRole("link", { name: /Porsche\s*300/ }).click();
  await expect(page).toHaveURL(/by=make.*then=model.*g=/);
  await expect(page.getByRole("heading", { name: "Porsche Taycan" })).toBeVisible();
  await page.mouse.wheel(0, 1500);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
  const scrolled = await page.evaluate(() => window.scrollY);
  const there = page.url();
  // A photo in view, so the click doesn't scroll.
  expect(await page.evaluate(() => document.elementFromPoint(800, 400)?.tagName)).toBe("IMG");
  await page.mouse.click(800, 400);
  await page.getByRole("button", { name: "Confirm Porsche 911" }).click();
  await expect(page.getByText("Confirmed Porsche 911")).toBeVisible();
  await page.keyboard.press("Escape");

  // Away and Back: the same group, grouping and place.
  await page.getByRole("link", { name: "Library" }).first().click();
  await expect(page).toHaveURL(/\/gallery/);
  await page.goBack();
  await expect(page).toHaveURL(there);
  await expect(page.getByRole("combobox", { name: "Group by" })).toHaveValue("make");
  await expect(page.getByRole("combobox", { name: "Then by" })).toHaveValue("model");
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(scrolled - 50);
  expect(await page.evaluate(() => window.scrollY)).toBeLessThan(scrolled + 50);

  // Off: the page and its nav go, and its address switches nothing on.
  await page.goto("/settings/modes");
  await page.getByRole("switch", { name: "Vehicles" }).click();
  await expect(page.getByRole("switch", { name: "Vehicles" })).not.toBeChecked();
  await expect(page.getByRole("link", { name: "Vehicles", exact: true })).toHaveCount(0);
  await page.goto("/vehicles");
  await expect(page).not.toHaveURL(/\/vehicles/);
  expect(await page.evaluate(() => document.documentElement.dataset.mode)).not.toBe("vehicles");
  expect((await (await page.request.get("/api/settings")).json()).modes).toEqual(["general"]);
});
