// A vehicle photo in the Library's viewer, on the extreme seed with Vehicles on: its chip row
// (suggestions, details, a very long model and event, hundreds of car numbers) and Identify, each
// theme and window size, into SCREENS_DIR/vehicles. The accept key confirms the sure suggestion
// and Undo takes it back. Runs only for `npm run screens -- --pages=vehicles`.
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { LOCAL_DATABASE_URL } from "../support/constants.js";
import { EXTREME_ACCOUNT, seedExtreme, seedGeneral } from "../support/extremeLibrary.js";
import { HEADERS } from "../support/library.js";
import { SIZES, THEMES } from "./pages.js";

const OUT = path.join(process.env.SCREENS_DIR ?? path.join("screens", "latest"), "vehicles");
const wanted = process.env.SCREENS_PAGES?.split(",").includes("vehicles");
test.skip(!wanted, "only with --pages=vehicles");
test.describe.configure({ mode: "serial" });

const LONG_MODEL = "Extraordinarily Long Custom Build ".repeat(4).slice(0, 120).trim();
const LONG_EVENT = "Silverstone Trackday 2026 Extraordinarily Long Event Name ".repeat(4).slice(0, 200).trim();
let first = "";

test.beforeAll(async () => {
  test.setTimeout(300_000);
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? LOCAL_DATABASE_URL });
  await db.connect();
  try {
    await seedExtreme(db);
    await seedGeneral(db, ["wildlife", "vehicles", "general"]);
    // The two newest General photos become vehicle photos, shown first in the Library.
    const ids = (
      await db.query<{ id: string; user_id: string }>(
        `UPDATE captures_all SET domain = 'vehicles', taken_at = TIMESTAMPTZ '2031-01-01 10:00+00' + n * INTERVAL '1 day'
           FROM (SELECT id AS cid, row_number() OVER (ORDER BY id) AS n FROM captures_all
                  WHERE domain = 'general' ORDER BY id LIMIT 2) pick
          WHERE id = pick.cid RETURNING id, user_id`,
      )
    ).rows.sort((a, b) => a.id.localeCompare(b.id));
    const [older, newer] = ids;
    first = newer.id;
    const subject = async (name: string, parent: string) =>
      (
        await db.query<{ id: string }>(
          `SELECT s.id FROM vehicle_subjects s JOIN vehicle_subjects p ON p.id = s.parent_id
            WHERE s.name = $1 AND p.name = $2 AND s.owner_user_id IS NULL`,
          [name, parent],
        )
      ).rows[0].id;
    // A keyword names the aircraft outright; the picture only half-recognises another.
    await db.query(
      `INSERT INTO capture_vehicle_subjects (capture_id, subject_id, state, source, confidence)
       VALUES ($1, $2, 'suggested', 'keyword', NULL), ($1, $3, 'suggested', 'picture', 0.35)`,
      [newer.id, await subject("A320ceo", "A320 family"), await subject("737", "Boeing")],
    );
    await db.query(`UPDATE captures_all SET tags = $2 WHERE id = $1`, [
      newer.id,
      ["Operator|Harbour Air", "Registration|G-LFRA", `Event|${LONG_EVENT}`, "Shot|Landing", "favourite"],
    ]);
    const own = await db.query<{ id: string }>(
      `INSERT INTO vehicle_subjects (kind, parent_id, level, name, source, owner_user_id)
       SELECT 'car', id, 'model', $1, 'user', $2 FROM vehicle_subjects WHERE name = 'Porsche' AND owner_user_id IS NULL
       RETURNING id`,
      [LONG_MODEL, older.user_id],
    );
    await db.query(
      `INSERT INTO capture_vehicle_subjects (capture_id, subject_id, state, source) VALUES ($1, $2, 'confirmed', 'user')`,
      [older.id, own.rows[0].id],
    );
    await db.query(`UPDATE captures_all SET tags = $2 WHERE id = $1`, [
      older.id,
      [`Event|${LONG_EVENT}`, ...Array.from({ length: 300 }, (_, i) => `Car|${i + 1}`)],
    ]);
  } finally {
    await db.end();
  }
});

async function openViewer(page: Page, nth: number) {
  await page.goto("/gallery");
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
  await page.locator("main img").nth(nth).click();
  await expect(page.getByRole("toolbar", { name: "Vehicle details" })).toBeVisible();
}

test("the accept key confirms the sure suggestion and Undo takes it back", async ({ browser }) => {
  const context = await browser.newContext();
  expect((await context.request.post("/api/auth/login", { headers: HEADERS, data: EXTREME_ACCOUNT })).ok()).toBe(true);
  const page = await context.newPage();
  await openViewer(page, 0);
  await expect(page.getByText("737?")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Confirmed Airbus A320ceo")).toBeVisible();
  const state = async () =>
    (await (await context.request.get(`/api/vehicles/photos?captureId=${first}`)).json()).items[0].subjects;
  expect(await state()).toEqual([expect.objectContaining({ name: "Airbus A320ceo", state: "confirmed" })]);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect
    .poll(async () => (await state()).map((s: { state: string }) => s.state))
    .toEqual(["suggested", "suggested"]);
  await context.close();
});

for (const theme of THEMES) {
  for (const size of SIZES) {
    test(`${theme} ${size.width}`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: size, colorScheme: theme });
      await context.addInitScript((t) => localStorage.setItem("lifer-theme", t), theme);
      expect((await context.request.post("/api/auth/login", { headers: HEADERS, data: EXTREME_ACCOUNT })).ok()).toBe(
        true,
      );
      const page = await context.newPage();
      const shot = (name: string) => page.screenshot({ path: path.join(OUT, `${name}-${theme}-${size.width}.png`) });
      await openViewer(page, 0);
      await page.waitForTimeout(600);
      await shot("viewer-suggested");
      await page.keyboard.press("s");
      await expect(page.getByRole("dialog", { name: "Identify vehicle" })).toBeVisible();
      await page.getByPlaceholder("Search makes and models").fill("boeing 7");
      await page.waitForTimeout(800);
      await shot("identify");
      await page.keyboard.press("Escape");
      await page.keyboard.press("ArrowRight");
      await expect(page.getByRole("button", { name: /\d+ more/ })).toBeVisible();
      await page.waitForTimeout(600);
      await shot("viewer-extreme");
      await page.getByRole("button", { name: /\d+ more/ }).click();
      await page.waitForTimeout(300);
      await shot("viewer-extreme-unfolded");
      await context.close();
    });
  }
}
