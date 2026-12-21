// Pick photos first on the desktop-mode API (support/desktopServer.ts): a 400-photo folder with a
// very long file name in the grid, reviewed full size with P and X, closed to the grid with Esc,
// peeked with Space, then hidden by the switch and brought back with Undo, ticks kept. Screenshots
// in light and dark go to screens/<date>/import-pick/ for the HIG review.
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { request as playwrightRequest, type Page } from "@playwright/test";
import sharp from "sharp";
import { DESKTOP_URL, startDesktopApi, type DesktopApi } from "../support/desktopServer.js";
import { HEADERS, clearImportJobs } from "../support/library.js";
import { expect, test } from "../support/test.js";

const LAUNCH = randomBytes(32).toString("hex");
const COUNT = 400;
// Sorts first, so the viewer opens on it.
const LONG = `${"Barred_Owl_on_a_fence_post_at_dawn_".repeat(6)}0000.jpg`;
const SHOTS = path.resolve("screens", new Date().toISOString().slice(0, 10), "import-pick");

let dir = "";
let folder = "";
let api: DesktopApi | null = null;

test.describe.configure({ mode: "serial" });
test.use({ baseURL: DESKTOP_URL });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  dir = mkdtempSync(path.join(os.tmpdir(), "lifer-e2e-import-pick-"));
  folder = path.join(dir, "photos", "Owl Prowl");
  mkdirSync(folder, { recursive: true });
  // Landscape frames in a few colours, so the grid and the viewer show real pictures.
  for (let i = 0; i < COUNT; i++) {
    const hue = (i * 47) % 360;
    const jpeg = await sharp({
      create: {
        width: 900,
        height: 600,
        channels: 3,
        background: { r: 60 + (hue % 120), g: 90 + ((hue * 3) % 100), b: 70 + ((hue * 7) % 110) },
      },
    })
      .jpeg()
      .toBuffer();
    const name = i === 0 ? LONG : `OWL_${String(i).padStart(4, "0")}.jpg`;
    writeFileSync(path.join(folder, name), Buffer.concat([jpeg, Buffer.from(`#${i}`)]));
  }
  api = await startDesktopApi(LAUNCH, dir);
  mkdirSync(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  if (api) {
    const shell = await playwrightRequest.newContext({
      baseURL: DESKTOP_URL,
      extraHTTPHeaders: { ...HEADERS, "x-lifer-launch-token": LAUNCH },
    });
    await clearImportJobs(shell, dir);
    await shell.dispose();
  }
  await api?.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// The desktop shell: the session secret, and a folder dialog answering the folder queued here.
async function stubShell(page: Page) {
  await page.addInitScript(
    ({ launch }) => {
      const w = window as unknown as Record<string, unknown>;
      const answers: Record<string, () => unknown> = {
        local_api_credential: () => launch,
        "plugin:dialog|open": () => sessionStorage.getItem("e2e:folder"),
        local_inference_status: () => ({ state: "off" }),
        plugins_list: () => [],
      };
      const invoke = async (cmd: string) => answers[cmd]?.() ?? null;
      let callbacks = 0;
      w.__TAURI__ = { core: { invoke } };
      w.__TAURI_INTERNALS__ = {
        invoke,
        transformCallback: () => ++callbacks,
        metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
      };
      w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
      localStorage.setItem("lifer:import.pickFirst", "1");
    },
    { launch: LAUNCH },
  );
}

async function shoot(page: Page, name: string) {
  for (const theme of ["light", "dark"] as const) {
    // The theme follows the system by default, so this switches it live.
    await page.emulateMedia({ colorScheme: theme });
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${theme}.png`) });
  }
}

test("picks from a big folder full size, keyboard first, and the switch hides the grid undoably", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 860 });
  await stubShell(page);
  // Every request the page makes, to show the viewer never asks for a whole file.
  const requests: string[] = [];
  page.on("request", (r) => requests.push(new URL(r.url()).pathname + new URL(r.url()).search));
  await page.goto("/import");
  await expect(page.getByRole("switch", { name: "Move photos into my library" })).toBeVisible();
  await expect(page.getByRole("switch", { name: "Pick photos first" })).toBeChecked();

  await page.evaluate((p) => sessionStorage.setItem("e2e:folder", p), folder);
  await page.getByRole("button", { name: "Choose a folder" }).click();
  const grid = page.getByRole("region", { name: "Photos to pick from" });
  await expect(grid).toBeVisible({ timeout: 60_000 });
  await expect(grid.getByText(`${COUNT} photos.`, { exact: false })).toBeVisible({ timeout: 60_000 });
  await grid.scrollIntoViewIfNeeded();
  // The magnifier shows on hover, as on the iNaturalist cards.
  await grid.getByTestId("photo-tile").first().hover();
  await shoot(page, "grid");

  // The visible way in: the bar's button opens the first photo.
  await grid.getByRole("button", { name: "Review full size" }).click();
  const viewer = page.getByRole("dialog", { name: "Photo viewer" });
  await expect(viewer.getByText(LONG)).toBeVisible();
  await expect(viewer.getByText(`1 / ${COUNT}`)).toBeVisible();
  await shoot(page, "viewer");

  await page.keyboard.press("p");
  await expect(viewer.getByText("OWL_0001.jpg")).toBeVisible();
  await expect(viewer.getByText("1 picked")).toBeVisible();
  await page.keyboard.press("x");
  await expect(viewer.getByText("OWL_0002.jpg")).toBeVisible();
  await page.keyboard.press("p");
  await page.keyboard.press("ArrowLeft");
  await expect(viewer.getByText("OWL_0002.jpg")).toBeVisible();
  await expect(viewer.getByRole("button", { name: "Picked" })).toBeVisible();
  await expect(viewer.getByText("2 picked")).toBeVisible();
  await shoot(page, "viewer-picked");

  // Esc goes back to the grid, the same selection, focus on the photo it was showing.
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(grid.getByText("2 selected")).toBeVisible();
  await expect(page.locator('[data-pick-index="2"] button').first()).toBeFocused();

  // Space looks (Quick Look), Space again closes; the tile's tick never changes.
  await page.keyboard.press(" ");
  await expect(viewer.getByText("OWL_0002.jpg")).toBeVisible();
  await page.keyboard.press(" ");
  await expect(viewer).toHaveCount(0);
  await expect(grid.getByText("2 selected")).toBeVisible();

  // Off hides the grid and says where the photos went; Undo brings it back as it was.
  await page.getByRole("switch", { name: "Pick photos first" }).click();
  await expect(grid).toHaveCount(0);
  const toast = page.getByText(`${COUNT} photos to pick from are kept`, { exact: false });
  await expect(toast).toBeVisible();
  await shoot(page, "switched-off");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(grid).toBeVisible();
  await expect(grid.getByText("2 selected")).toBeVisible();

  // Previews only: the page never fetched a folder's whole file.
  expect(requests.some((r) => r.startsWith("/api/uploads/source-folders/file"))).toBe(false);
  expect(requests.some((r) => r.startsWith("/api/uploads/source-folders/thumb") && r.includes("size=large"))).toBe(
    true,
  );
});
