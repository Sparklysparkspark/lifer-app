// Beaver with only General: the first run reaches the library without asking for the pack index
// or any region, and a Wildlife-only server job never starts.
import { startBeaverFirstRun, watchApiPaths } from "../support/beaverFirstRun.js";
import { expect, test } from "../support/test.js";

test("General alone reaches the library and never asks for packs or regions", async ({ page }) => {
  const paths = watchApiPaths(page);
  await startBeaverFirstRun(page);

  await page.getByRole("checkbox", { name: /General/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Your photos" })).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Where your photos will go" })).toBeVisible();
  await page.getByRole("button", { name: "Open my library" }).click();
  await expect(page).toHaveURL(/\/gallery/);

  const settings = await (await page.request.get("/api/settings")).json();
  expect(settings.modes).toEqual(["general"]);
  // Past the update banner's delayed check (UpdatesBanner.tsx), which would ask the server for the pack list.
  await page.waitForTimeout(6_000);
  expect(paths.filter((p) => p.startsWith("/offline-packs") || p.startsWith("/regions"))).toEqual([]);
});
