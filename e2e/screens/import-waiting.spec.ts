// The Import review while species are still being set up: rows matched before their species were
// installed say so instead of reading as no match, into SCREENS_DIR/import-waiting. Runs only for
// `npm run screens -- --pages=import-waiting`.
import path from "node:path";
import { expect, test } from "@playwright/test";
import pg from "pg";
import sharp from "sharp";
import { LOCAL_DATABASE_URL } from "../support/constants.js";
import { EXTREME_ACCOUNT, seedSparse } from "../support/extremeLibrary.js";
import { HEADERS } from "../support/library.js";
import { THEMES } from "./pages.js";

const OUT = path.join(process.env.SCREENS_DIR ?? path.join("screens", "latest"), "import-waiting");
const wanted = process.env.SCREENS_PAGES?.split(",").includes("import-waiting");
test.skip(!wanted, "only with --pages=import-waiting");
test.describe.configure({ mode: "serial" });

const SIZES = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];
const waiting = {
  takenAt: null,
  cameraTime: null,
  keywords: [],
  cull: null,
  possibleDuplicate: null,
  suggestions: [],
  burst: null,
  matchingMs: null,
  pace: "normal",
  previewDataUrl: null,
  stagedId: null,
  uploadId: null,
  notWildlife: null,
  invertebrate: null,
  rawMatch: null,
  editedVersionOf: null,
  subject: null,
  gps: null,
  waitingForSpecies: true,
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? LOCAL_DATABASE_URL });
  await db.connect();
  try {
    await seedSparse(db, { items: 1 });
  } finally {
    await db.end();
  }
});

for (const theme of THEMES) {
  for (const size of SIZES) {
    test(`${theme} ${size.width}`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: size, colorScheme: theme });
      await context.addInitScript((t) => localStorage.setItem("lifer-theme", t), theme);
      expect((await context.request.post("/api/auth/login", { headers: HEADERS, data: EXTREME_ACCOUNT })).ok()).toBe(
        true,
      );
      await context.route("**/api/uploads/inspect", (route) => route.fulfill({ json: waiting }));
      const page = await context.newPage();
      await page.goto("/import");
      const jpeg = await sharp({ create: { width: 640, height: 427, channels: 3, background: "#a0522d" } })
        .jpeg()
        .toBuffer();
      await page
        .locator('input[type="file"]')
        .first()
        .setInputFiles(
          ["IMG_0412.CR3.jpg", "IMG_0413.jpg"].map((name) => ({ name, mimeType: "image/jpeg", buffer: jpeg })),
        );
      const status = page.getByText("Matches once species finish setting up").first();
      await expect(status).toBeVisible({ timeout: 30_000 });
      await status.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(OUT, `${theme}-${size.width}.png`), fullPage: false });
      await context.close();
    });
  }
}
