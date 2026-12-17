// Right-click menus: the same actions as an item's ⋯, at the pointer, with the keyboard in the menu
// and not in the page behind it. In a real browser, since jsdom can focus what isn't visible yet.
import type { Page } from "@playwright/test";
import { SPECIES } from "../support/fixtureCatalog.js";
import { seedTrip } from "../support/library.js";
import { expect, test } from "../support/test.js";

const focusedItem = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el?.getAttribute("role") === "menuitem" ? el.textContent : null;
  });

test("right-clicking cards, photos, a selection and the viewer opens their menus", async ({ page }) => {
  // Its own name per run: a retry finds the first try's trip still there.
  const TRIP = `E2E Right Click ${Date.now()}`;
  const trip = await seedTrip(
    page.request,
    TRIP,
    [1, 2, 3].map((day) => ({
      file: `rightclick-${day}.jpg`,
      species: SPECIES.chickadee,
      taken: `2022:03:0${day} 10:00:00`,
      tint: 60 + day,
    })),
  );
  const menu = page.getByRole("menu");

  // A trip's card: its ⋯ menu, at the pointer.
  await page.goto("/trips");
  const card = page.getByRole("link", { name: new RegExp(TRIP) });
  const box = (await card.boundingBox())!;
  await page.mouse.click(box.x + 40, box.y + 60, { button: "right" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Rename", "Delete"]);
  const at = (await menu.boundingBox())!;
  expect(Math.abs(at.x - (box.x + 40))).toBeLessThan(12);
  expect(Math.abs(at.y - (box.y + 60))).toBeLessThan(12);
  await expect.poll(() => focusedItem(page)).toBe("Rename");
  await page.keyboard.press("ArrowDown");
  expect(await focusedItem(page)).toBe("Delete");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // A photo. A letter goes to the menu, never to the page's own shortcuts.
  await page.goto(`/gallery?tripId=${trip.id}`);
  const tiles = page.getByTestId("photo-tile");
  await expect(tiles).toHaveCount(3);
  await tiles.first().click({ button: "right" });
  await expect.poll(() => focusedItem(page)).not.toBeNull();
  await page.evaluate(() => {
    const w = window as unknown as { leaked: string[] };
    w.leaked = [];
    window.addEventListener("keydown", (e) => w.leaked.push(e.key));
  });
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("x");
  expect(await page.evaluate(() => (window as unknown as { leaked: string[] }).leaked)).toEqual([]);
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");

  // A selection: its actions on a selected photo, the photo's own outside it.
  await page.getByRole("button", { name: "Select", exact: true }).click();
  for (const i of [0, 1]) await tiles.nth(i).getByRole("checkbox", { name: "Select photo" }).check();
  await tiles.first().click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "Correct ID" })).toBeVisible();
  // The right button never ticks or unticks.
  await expect(page.getByText("2 selected")).toBeVisible();
  await page.keyboard.press("Escape");
  await tiles.nth(2).click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "View species" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("2 selected")).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();

  // The full-size photo.
  await tiles.first().click();
  const viewer = page.getByRole("dialog");
  await viewer.click({ button: "right", position: { x: 500, y: 300 } });
  await expect(menu.getByRole("menuitem", { name: "Add to album" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(viewer).toBeVisible();
});
