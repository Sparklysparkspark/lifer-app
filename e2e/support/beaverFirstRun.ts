// Beaver's first run in the browser: the desktop shell sets window.__LIFER_APP__ before the page
// loads, so the tests do the same, then make the account and reach the "What do you photograph?" step.
import { expect, type Page } from "@playwright/test";
import { ACCOUNT } from "./constants.js";

/** Paths the page asked the API for, to check what a first run never requests. */
export function watchApiPaths(page: Page): string[] {
  const paths: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname.startsWith("/api/")) paths.push(url.pathname.slice(4));
  });
  return paths;
}

export async function startBeaverFirstRun(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as { __LIFER_APP__?: string }).__LIFER_APP__ = "beaver";
  });
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByPlaceholder("Email").fill(ACCOUNT.email);
  await page.getByPlaceholder("Password", { exact: true }).fill(ACCOUNT.password);
  await page.getByPlaceholder("Confirm password").fill(ACCOUNT.password);
  await page.getByRole("button", { name: "Make account" }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
  await expect(page.getByRole("heading", { name: "What do you photograph?" })).toBeVisible();
  // Nothing starts ticked.
  await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled();
}
