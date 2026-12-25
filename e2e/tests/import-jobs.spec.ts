// Running imports: the tester's sequence on the desktop-mode API (support/desktopServer.ts). A
// 3,600-photo folder, then a 140-photo one while the first runs: both listed, each paused and
// cancelled on its own, a species confirmed in the small one stays quick, a reload keeps both, and
// cancelling the big one stops its work.
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { request as playwrightRequest, type APIRequestContext, type Page, type Route } from "@playwright/test";
import sharp from "sharp";
import { DESKTOP_URL, startDesktopApi, type DesktopApi } from "../support/desktopServer.js";
import { SPECIES } from "../support/fixtureCatalog.js";
import { HEADERS, clearImportJobs, json } from "../support/library.js";
import { expect, test } from "../support/test.js";

const LAUNCH = randomBytes(32).toString("hex");
const SHELL = { ...HEADERS, "x-lifer-launch-token": LAUNCH };
const BIG = "2024 Animals";
const SMALL = "Heron Pond";

let dir = "";
let api: DesktopApi | null = null;
let shell: APIRequestContext;
let big = "";
let small = "";

interface Job {
  id: string;
  paths: string[];
  state: string;
  processed: number;
}
// Other specs' folder jobs share the server, so only this spec's own folders count.
const listJobs = async () =>
  (await json<{ jobs: Job[] }>(await shell.get("/api/imports/jobs"))).jobs.filter((j) => j.paths[0]?.startsWith(dir));

// Small camera-like JPEGs: one picture, each file made unique by bytes after its end marker.
async function folder(name: string, count: number, prefix: string): Promise<string> {
  const at = path.join(dir, "photos", name);
  mkdirSync(at, { recursive: true });
  const jpeg = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 90, g: 120, b: 80 } } })
    .jpeg()
    .toBuffer();
  for (let i = 0; i < count; i++)
    writeFileSync(
      path.join(at, `${prefix}_${String(i).padStart(4, "0")}.jpg`),
      Buffer.concat([jpeg, Buffer.from(`#${i}`)]),
    );
  return at;
}

test.describe.configure({ mode: "serial" });
// No trace on a retry: it copies the whole page, thousands of rows, at every step.
test.use({ baseURL: DESKTOP_URL, trace: "off" });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  dir = mkdtempSync(path.join(os.tmpdir(), "lifer-e2e-import-jobs-"));
  big = await folder(BIG, 3600, "IMG");
  small = await folder(SMALL, 140, "HERON");
  api = await startDesktopApi(LAUNCH, dir);
  shell = await playwrightRequest.newContext({ baseURL: DESKTOP_URL, extraHTTPHeaders: SHELL });
});

test.afterAll(async () => {
  if (shell) await clearImportJobs(shell, dir);
  await shell?.dispose();
  await api?.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// The desktop shell: the session secret, and a folder dialog answering the folders queued here.
async function stubShell(page: Page) {
  await page.addInitScript(
    ({ launch }) => {
      const w = window as unknown as Record<string, unknown>;
      const answers: Record<string, () => unknown> = {
        local_api_credential: () => launch,
        "plugin:dialog|open": () => {
          const folders: string[] = JSON.parse(sessionStorage.getItem("e2e:folders") ?? "[]");
          const next = folders.shift() ?? null;
          sessionStorage.setItem("e2e:folders", JSON.stringify(folders));
          return next;
        },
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
    },
    { launch: LAUNCH },
  );
}

const chooseFolder = async (page: Page, folderPath: string) => {
  await page.evaluate((p) => sessionStorage.setItem("e2e:folders", JSON.stringify([p])), folderPath);
  await page.getByRole("button", { name: "Choose a folder" }).click();
};
const running = (page: Page) => page.getByRole("region", { name: "Running imports" });
const line = (page: Page, name: string) => running(page).getByRole("listitem").filter({ hasText: name });

test("runs two folders at once, each paused and cancelled on its own, through a reload", async ({ page }) => {
  test.setTimeout(240_000);
  await stubShell(page);
  // Every request the page makes, to show the folders' photos are never read, copied or checked here.
  const requests: string[] = [];
  page.on("request", (r) => requests.push(new URL(r.url()).pathname + new URL(r.url()).search));
  await page.goto("/import");
  // Desktop-only, so the folder dialog is the shell's from here on.
  await expect(page.getByRole("switch", { name: "Move photos into my library" })).toBeVisible();
  // The page starts on the first downloaded country: chosen before that, the jobs check with no
  // region and the page checks their photos again for it.
  await expect.poll(() => page.evaluate(() => localStorage.getItem("lifer:lastRegionId"))).not.toBeNull();

  // The big folder is listed the moment it's chosen, counting as it goes.
  await chooseFolder(page, big);
  await expect(line(page, BIG)).toBeVisible({ timeout: 5000 });
  await chooseFolder(page, small);
  await expect(line(page, SMALL)).toBeVisible({ timeout: 5000 });
  for (const name of [BIG, SMALL]) {
    await expect(line(page, name).getByRole("button", { name: /^(Pause|Resume)$/ })).toBeVisible();
    await expect(line(page, name).getByRole("button", { name: "Cancel" })).toBeVisible();
  }

  // Paused on its own: the small one carries on.
  await line(page, BIG).getByRole("button", { name: "Pause" }).click();
  await expect(line(page, BIG).getByText(/^Paused/)).toBeVisible();
  const bigJob = (await listJobs()).find((j) => j.paths[0] === big)!;
  await expect.poll(async () => (await listJobs()).find((j) => j.id === bigJob.id)?.state).toBe("paused");
  await expect(line(page, SMALL).getByText(/^(Reading|Done)/)).toBeVisible({ timeout: 60_000 });
  await line(page, BIG).getByRole("button", { name: "Resume" }).click();
  await expect(line(page, BIG).getByRole("button", { name: "Pause" })).toBeVisible();

  // A species confirmed in the small folder's review, quickly, while the big one runs.
  const row = page.locator("[data-import-row]").filter({ hasText: "HERON_0000.jpg" });
  // waitFor, not expect: an expect that has to wait describes the whole page, which takes minutes
  // once the big folder's rows are in it.
  await row.waitFor({ timeout: 60_000 });
  await row.scrollIntoViewIfNeeded();
  const picker = row.getByRole("combobox", { name: "Type a species…" });
  if (!(await picker.isVisible())) await row.getByRole("button", { name: "Type a species…" }).click();
  await picker.fill("chickadee");
  const option = page.getByRole("option", { name: new RegExp(SPECIES.chickadee.commonName) });
  await option.waitFor();
  // Confirming is the page's own: it shows with every API answer held back, so the busy jobs can't slow it.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const hold = async (route: Route) => {
    await held;
    await route.continue();
  };
  await page.route("**/api/**", hold);
  await option.click();
  await expect(page.getByText(/1 ready to import/).first()).toBeVisible();
  release();
  await page.unroute("**/api/**", hold);
  // The API answers quickly while both run.
  const asked = Date.now();
  await listJobs();
  expect(Date.now() - asked).toBeLessThan(1000);

  // A reload keeps both, and the small folder's review rebuilds.
  await page.reload();
  await expect(line(page, BIG)).toBeVisible();
  await expect(line(page, SMALL)).toBeVisible();
  await page.locator("[data-import-row]").filter({ hasText: "HERON_0000.jpg" }).waitFor({ timeout: 30_000 });

  // Cancelled: gone, its work stops, the small one stays.
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().includes(bigJob.id)),
    line(page, BIG).getByRole("button", { name: "Cancel" }).click(),
  ]);
  await expect(line(page, BIG)).toHaveCount(0);
  await expect(line(page, SMALL)).toBeVisible();
  // A look already on its way when it was cancelled may still land.
  await page.waitForTimeout(1500);
  const afterCancel = requests.length;
  await page.waitForTimeout(3000);
  expect((await listJobs()).map((j) => j.paths[0])).toEqual([small]);
  expect(requests.slice(afterCancel).some((r) => r.includes(bigJob.id))).toBe(false);
  await expect(page.locator("[data-import-row]").filter({ hasText: "IMG_0000.jpg" })).toHaveCount(0);
  // The folders' files were read, copied and checked by the jobs, never by the page.
  expect(
    requests.some((r) => r.startsWith("/api/uploads/inspect") || r.startsWith("/api/uploads/source-folders/stage")),
  ).toBe(false);
});
