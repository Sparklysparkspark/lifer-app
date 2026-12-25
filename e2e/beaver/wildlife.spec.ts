// Beaver with Wildlife and General: the first run reaches the regions step, and going back to
// untick Wildlife while its load runs leaves the app working with General alone.
import { startBeaverFirstRun } from "../support/beaverFirstRun.js";
import { expect, test } from "../support/test.js";

test("Wildlife and General reach regions, and unticking Wildlife mid-load leaves a working app", async ({ page }) => {
  await startBeaverFirstRun(page);

  await page.getByRole("checkbox", { name: /Wildlife/ }).check();
  await page.getByRole("checkbox", { name: /General/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Where do you photograph wildlife?" })).toBeVisible();

  // Wildlife's load is under way on the server; take Wildlife back off.
  await page.getByRole("button", { name: /Back/ }).click();
  await expect(page.getByRole("heading", { name: "What do you photograph?" })).toBeVisible();
  await page.getByRole("checkbox", { name: /Wildlife/ }).uncheck();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Your photos" })).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Open my library" }).click();
  await expect(page).toHaveURL(/\/gallery/);

  const settings = await (await page.request.get("/api/settings")).json();
  expect(settings.modes).toEqual(["general"]);
  // Wildlife's work finishing, or never having been needed, is not an error for the account.
  expect((await page.request.get("/api/settings/modes/wildlife/status")).ok()).toBe(true);
  // The app still answers after a reload.
  await page.reload();
  await expect(page).toHaveURL(/\/gallery/);
  await expect(page.getByRole("navigation").first()).toBeVisible();
});
