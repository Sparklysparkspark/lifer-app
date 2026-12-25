// Sports Events and an Event page on the extreme seed with Sports on: 500 events across seasons
// (some with 200-character names), an event of 60 photos with team and player tags, each theme
// and window size, into SCREENS_DIR/sports-events. Also the empty and offline states, and Undo
// for delete and split. Runs only for `npm run screens -- --pages=sports-events`.
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import pg from "pg";
import { LOCAL_DATABASE_URL } from "../support/constants.js";
import { EXTREME_ACCOUNT, seedExtreme, seedGeneral } from "../support/extremeLibrary.js";
import { HEADERS } from "../support/library.js";
import { SIZES, THEMES } from "./pages.js";

const OUT = path.join(process.env.SCREENS_DIR ?? path.join("screens", "latest"), "sports-events");
const wanted = process.env.SCREENS_PAGES?.split(",").includes("sports-events");
test.skip(!wanted, "only with --pages=sports-events");
test.describe.configure({ mode: "serial" });

const LONG = "Regional Championship Semi-Final Extraordinarily Long Event Name ".repeat(4).slice(0, 200).trim();
const EVENTS = 500;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? LOCAL_DATABASE_URL });
  await db.connect();
  try {
    await seedExtreme(db);
    await seedGeneral(db, ["wildlife", "general", "sports"]);
    const user = (await db.query<{ id: string }>("SELECT id FROM users WHERE email = $1", [EXTREME_ACCOUNT.email]))
      .rows[0].id;
    await db.query(
      `INSERT INTO seasons (user_id, sport, name, starts_on, ends_on)
       VALUES ($1, 'soccer', '2026 Autumn League', '2026-08-01', '2026-12-31'),
              ($1, 'soccer', '2026 Spring League', '2026-01-01', '2026-07-31'),
              ($1, 'soccer', '2025 Season', '2025-01-01', '2025-12-31')`,
      [user],
    );
    await db.query(
      `INSERT INTO teams (user_id, sport, name) VALUES ($1, 'soccer', 'Riverside Lions'), ($1, 'soccer', 'Harbour Tigers')`,
      [user],
    );
    await db.query(
      `WITH made AS (
         INSERT INTO trips (id, user_id, name, source_folder, destination_folder, start_date, end_date, kind)
         SELECT gen_random_uuid(), $1,
                CASE WHEN i % 13 = 0 THEN left($2 || ' ' || i, 200) ELSE 'Match ' || lpad(i::text, 3, '0') END,
                '/nonexistent/sports/source/' || i, '/nonexistent/sports/library/' || i,
                DATE '2026-12-20' - i, DATE '2026-12-20' - i, 'event'
           FROM generate_series(0, $3::int - 1) AS i
         RETURNING id, start_date)
       INSERT INTO sports_events (trip_id, user_id, sport, season_id, venue, score)
       SELECT m.id, $1, 'soccer',
              (SELECT id FROM seasons WHERE user_id = $1 AND starts_on <= m.start_date AND ends_on >= m.start_date),
              CASE WHEN extract(day FROM m.start_date)::int % 3 = 0 THEN 'Riverside Park' END,
              CASE WHEN extract(day FROM m.start_date)::int % 2 = 0 THEN '3-1' END
         FROM made m`,
      [user, LONG, EVENTS],
    );
    await db.query(
      `INSERT INTO event_teams (trip_id, team_id, user_id, side)
       SELECT se.trip_id, t.id, $1, CASE t.name WHEN 'Riverside Lions' THEN 'home' ELSE 'away' END
         FROM sports_events se CROSS JOIN teams t WHERE se.user_id = $1 AND t.user_id = $1`,
      [user],
    );
    // The newest event holds 60 photos, tagged by team and player.
    await db.query(
      `WITH pick AS (SELECT id, row_number() OVER (ORDER BY id) AS n FROM captures_all
                      WHERE domain = 'general' AND user_id = $1 ORDER BY id LIMIT 60),
            ev AS (SELECT t.id FROM trips t JOIN sports_events se ON se.trip_id = t.id
                    WHERE t.user_id = $1 ORDER BY t.start_date DESC LIMIT 1)
       UPDATE captures_all c SET trip_id = (SELECT id FROM ev), domain = 'sports',
              tags = CASE WHEN pick.n % 2 = 0 THEN ARRAY['Team|Riverside Lions', 'Player|Sam Okafor']
                          ELSE ARRAY['Team|Harbour Tigers', 'Player|Jo Lindqvist'] END
         FROM pick WHERE c.id = pick.id`,
      [user],
    );
  } finally {
    await db.end();
  }
});

async function signedIn(
  browser: import("@playwright/test").Browser,
  theme: "light" | "dark",
  size: { width: number; height: number } = SIZES[1],
) {
  const context = await browser.newContext({ viewport: size, colorScheme: theme });
  await context.addInitScript((t) => localStorage.setItem("lifer-theme", t), theme);
  expect((await context.request.post("/api/auth/login", { headers: HEADERS, data: EXTREME_ACCOUNT })).ok()).toBe(true);
  return context;
}

const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

async function newestEventId(context: BrowserContext) {
  const list = await (await context.request.get("/api/sports/events?limit=1")).json();
  return list.items[0].tripId as string;
}

test("the list pages by 100 and long names do not overflow", async ({ browser }) => {
  const context = await signedIn(browser, "light", SIZES[0]);
  const page = await context.newPage();
  await page.goto("/sports");
  await expect(page.getByRole("heading", { name: "2026 Autumn League" })).toBeVisible();
  await expect(page.getByText("Showing 100 of 500 events")).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  await page.getByRole("button", { name: "Show more events" }).click();
  await expect(page.getByText("Showing 200 of 500 events")).toBeVisible();
  await context.close();
});

test("Stats in the Sports view keeps long event names inside a phone window", async ({ browser }) => {
  const context = await signedIn(browser, "light", SIZES[0]);
  await context.addInitScript(() => {
    (window as { __LIFER_APP__?: string }).__LIFER_APP__ = "beaver";
    localStorage.setItem("lifer:viewMode", "sports");
  });
  const page = await context.newPage();
  await page.goto("/stats");
  await expect(page.getByRole("link", { name: new RegExp(`^${LONG.slice(0, 40)}`) }).first()).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  await context.close();
});

test("empty and offline", async ({ browser }) => {
  const context = await signedIn(browser, "light");
  const page = await context.newPage();
  await page.route("**/api/sports/events?*", (r) => r.fulfill({ json: { items: [], total: 0 } }));
  await page.goto("/sports");
  await expect(page.getByText("No events yet")).toBeVisible();
  await expect(page.getByRole("button", { name: "Import photos" })).toBeVisible();
  await page.unroute("**/api/sports/events?*");
  await page.route("**/api/sports/events?*", (r) => r.abort());
  await page.reload();
  await expect(page.getByText("Couldn't load events")).toBeVisible();
  await context.close();
});

test("deleting an event and splitting photos both Undo", async ({ browser }) => {
  const context = await signedIn(browser, "light");
  const page = await context.newPage();
  const id = await newestEventId(context);
  const count = async () => (await (await context.request.get(`/api/sports/events/${id}`)).json()).photoCount as number;
  expect(await count()).toBe(60);

  await page.goto(`/sports/events/${id}`);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Select all" }).click();
  await page.getByRole("button", { name: "Split into new event" }).click();
  await expect(page.getByText(/Moved 60 photos into a new event/)).toBeVisible();
  await expect.poll(count).toBe(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(count).toBe(60);

  await context.close();
});

for (const theme of THEMES) {
  for (const size of SIZES) {
    test(`${theme} ${size.width}`, async ({ browser }) => {
      const context = await signedIn(browser, theme, size);
      const page = await context.newPage();
      const shot = (name: string) => page.screenshot({ path: path.join(OUT, `${name}-${theme}-${size.width}.png`) });
      await page.goto("/sports");
      await expect(page.getByRole("heading", { name: "2026 Autumn League" })).toBeVisible();
      await page.waitForTimeout(600);
      await shot("events");
      await page.goto(`/sports/events/${await newestEventId(context)}`);
      await expect(page.getByRole("button", { name: /Riverside Lions/ })).toBeVisible();
      await page.waitForTimeout(800);
      await shot("event");
      await page.getByRole("button", { name: /Riverside Lions/ }).click();
      await page.waitForTimeout(300);
      await shot("event-filtered");
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(page.getByRole("complementary", { name: "Event details" })).toBeVisible();
      await page.waitForTimeout(300);
      await shot("event-edit");
      await page.keyboard.press("Escape");
      await context.close();
    });
  }
}
