// Beaver with Sports: the first run reaches the library without asking for packs or regions, the
// view is plum in both themes with Events and Teams in the nav, the viewer's tag field expands a
// roster number to its player, and turning Sports off in Settings > Modes keeps its photos with Undo.
import pg from "pg";
import { startBeaverFirstRun, watchApiPaths } from "../support/beaverFirstRun.js";
import { ACCOUNT, LOCAL_DATABASE_URL } from "../support/constants.js";
import { writeSharedImages } from "../support/extremeLibrary.js";
import { expect, test } from "../support/test.js";
import type { Page } from "@playwright/test";

const PLUM = { accent: "#7a6494", light: "#5d4874", dark: "#c9b6de" };

async function query<T extends pg.QueryResultRow>(sql: string, params: unknown[]): Promise<T[]> {
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? LOCAL_DATABASE_URL });
  await db.connect();
  try {
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await db.end();
  }
}

/** Riverside Lions with Sam Lee in 23, and one Sports photo. */
async function seedSports(): Promise<string> {
  const files = await writeSharedImages();
  const [{ id: user }] = await query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [ACCOUNT.email]);
  await query(
    `WITH t AS (INSERT INTO teams (user_id, sport, name) VALUES ($1, 'soccer', 'Riverside Lions') RETURNING id),
          p AS (INSERT INTO players (user_id, name) VALUES ($1, 'Sam Lee') RETURNING id)
     INSERT INTO roster (user_id, team_id, player_id, number) SELECT $1, t.id, p.id, '23' FROM t, p`,
    [user],
  );
  const [{ id: capture }] = await query<{ id: string }>(
    `INSERT INTO captures_all (user_id, domain, fingerprint, taken_at)
     VALUES ($1, 'sports', 'beaver-sports-0', TIMESTAMPTZ '2026-06-01 10:00+00') RETURNING id`,
    [user],
  );
  await query(
    `WITH p AS (INSERT INTO photos (capture_id, display_path, thumb_path, width, height, kind)
                VALUES ($1, $2, $3, 480, 320, 'image') RETURNING id)
     UPDATE captures_all SET current_photo_id = (SELECT id FROM p) WHERE id = $1`,
    [capture, files.display, files.thumb],
  );
  return capture;
}

const token = (page: Page, name: string) =>
  page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);

test("Sports turns on at first run, tags from the roster in the viewer, and turns off with Undo", async ({ page }) => {
  const paths = watchApiPaths(page);
  await startBeaverFirstRun(page);
  await page.getByRole("checkbox", { name: /Sports/ }).check();
  await expect(page.getByText("Games and meets, filed by event, with teams and players")).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Open my library" }).click();
  await expect(page).toHaveURL(/\/(sports|gallery)/);
  expect((await (await page.request.get("/api/settings")).json()).modes).toEqual(["sports"]);
  const capture = await seedSports();

  // Plum in both themes, with Events and Teams in the nav.
  await page.goto("/sports");
  await expect.poll(() => token(page, "--color-accent")).toBe(PLUM.accent);
  expect(await token(page, "--color-link")).toBe(PLUM.light);
  await expect(page.getByRole("link", { name: "Events", exact: true }).first()).toBeVisible();
  await page.getByRole("link", { name: "Teams", exact: true }).first().click();
  await expect(page.getByText("Riverside Lions").first()).toBeVisible();
  await page.evaluate(() => localStorage.setItem("lifer-theme", "dark"));
  await page.reload();
  await expect.poll(() => token(page, "--color-link")).toBe(PLUM.dark);
  expect(await token(page, "--color-accent")).toBe(PLUM.accent);
  await page.evaluate(() => localStorage.setItem("lifer-theme", "light"));

  // The viewer's tag field reads #23 as the player who wears it.
  await page.goto("/gallery");
  const roster = page.waitForResponse((r) => /\/api\/sports\/teams\/[^/]+\/roster/.test(r.url()));
  await page.getByRole("img").first().click();
  await roster;
  const field = page.getByPlaceholder("Add a tag");
  await field.fill("#23");
  await field.press("Enter");
  await expect
    .poll(
      async () => (await query<{ tags: string[] }>(`SELECT tags FROM captures_all WHERE id = $1`, [capture]))[0].tags,
    )
    .toContain("Player|Sam Lee");
  await page.keyboard.press("Escape");

  // Off with General on: the nav goes, the photos stay, Undo brings it back.
  await page.goto("/settings/modes");
  await page.getByRole("switch", { name: "General" }).click();
  await expect(page.getByRole("switch", { name: "General" })).toBeChecked();
  await page.getByRole("switch", { name: "Sports" }).click();
  await expect(page.getByText("Sports is off. Its photos are kept.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Events", exact: true })).toHaveCount(0);
  expect((await query(`SELECT 1 FROM captures_all WHERE id = $1`, [capture])).length).toBe(1);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("switch", { name: "Sports" })).toBeChecked();
  expect((await (await page.request.get("/api/settings")).json()).modes).toEqual(["sports", "general"]);

  // Past the update banner's delayed check, which would ask the server for the pack list.
  await page.waitForTimeout(6_000);
  expect(paths.filter((p) => p.startsWith("/offline-packs") || p.startsWith("/regions"))).toEqual([]);
});
