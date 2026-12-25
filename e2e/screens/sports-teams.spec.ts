// Teams, a team's roster, a Player page and tagging by roster on the extreme seed with Sports on:
// 60 teams (some with 200-character names), a 300-player roster, an event of 60 photos. Tags a
// selection by =23= and by #23, checks Undo, then screenshots each theme and window size into
// SCREENS_DIR/sports-teams. Runs only for `npm run screens -- --pages=sports-teams`.
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import pg from "pg";
import { LOCAL_DATABASE_URL } from "../support/constants.js";
import { EXTREME_ACCOUNT, seedExtreme, seedGeneral } from "../support/extremeLibrary.js";
import { HEADERS } from "../support/library.js";
import { SIZES, THEMES } from "./pages.js";

const OUT = path.join(process.env.SCREENS_DIR ?? path.join("screens", "latest"), "sports-teams");
const wanted = process.env.SCREENS_PAGES?.split(",").includes("sports-teams");
test.skip(!wanted, "only with --pages=sports-teams");
test.describe.configure({ mode: "serial" });

const LONG = "Extraordinarily Long Name Of A Youth Academy Under Fourteens Development Side ".repeat(4);

test.beforeAll(async () => {
  test.setTimeout(300_000);
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? LOCAL_DATABASE_URL });
  await db.connect();
  try {
    await seedExtreme(db);
    await seedGeneral(db, ["wildlife", "general", "sports"]);
    const user = (await db.query<{ id: string }>("SELECT id FROM users WHERE email = $1", [EXTREME_ACCOUNT.email]))
      .rows[0].id;
    const season = (
      await db.query<{ id: string }>(
        `INSERT INTO seasons (user_id, sport, name, starts_on, ends_on)
         VALUES ($1, 'soccer', '2026 Autumn League', '2026-08-01', '2026-12-31') RETURNING id`,
        [user],
      )
    ).rows[0].id;
    await db.query(
      `INSERT INTO teams (user_id, sport, name)
       SELECT $1, CASE WHEN i > 1 AND i % 3 = 0 THEN 'basketball' ELSE 'soccer' END,
              CASE i WHEN 0 THEN 'Riverside Lions' WHEN 1 THEN 'Harbour Tigers'
                     ELSE CASE WHEN i % 10 = 0 THEN left(i || ' ' || $2, 200) ELSE 'Team ' || lpad(i::text, 2, '0') END END
         FROM generate_series(0, 59) AS i`,
      [user, LONG],
    );
    // 300 Lions with numbers 1 to 300 (every 50th name 200 characters), and 20 Tigers.
    await db.query(
      `INSERT INTO players (user_id, name)
       SELECT $1::uuid, CASE WHEN i = 23 THEN 'Sam Okafor' WHEN i % 50 = 0 THEN left(i || ' ' || $2, 200) ELSE 'Lion ' || i END
         FROM generate_series(1, 300) AS i
       UNION ALL SELECT $1::uuid, CASE WHEN i = 23 THEN 'Jo Lindqvist' ELSE 'Tiger ' || i END FROM generate_series(1, 30) AS i WHERE i % 3 = 0 OR i = 23`,
      [user, LONG],
    );
    await db.query(
      `INSERT INTO roster (user_id, team_id, player_id, season_id, number)
       SELECT $1, t.id, p.id, $2, coalesce(substring(p.name from '^(?:Lion|Tiger) ([0-9]+)$'), substring(p.name from '^([0-9]+) '),
                                           CASE p.name WHEN 'Sam Okafor' THEN '23' WHEN 'Jo Lindqvist' THEN '23' END)
         FROM players p JOIN teams t ON t.user_id = $1
          AND t.name = CASE WHEN p.name LIKE 'Tiger %' OR p.name = 'Jo Lindqvist' THEN 'Harbour Tigers' ELSE 'Riverside Lions' END
        WHERE p.user_id = $1`,
      [user, season],
    );
    // The newest event, Lions v Tigers in that season, holds 60 photos.
    const trip = (
      await db.query<{ id: string }>(
        `INSERT INTO trips (user_id, name, source_folder, destination_folder, start_date, end_date, kind)
         VALUES ($1, 'Lions v Tigers', '/nonexistent/sports/source', '/nonexistent/sports/library', '2026-12-20', '2026-12-20', 'event')
         RETURNING id`,
        [user],
      )
    ).rows[0].id;
    await db.query(`INSERT INTO sports_events (trip_id, user_id, sport, season_id) VALUES ($1, $2, 'soccer', $3)`, [
      trip,
      user,
      season,
    ]);
    await db.query(
      `INSERT INTO event_teams (trip_id, team_id, user_id, side)
       SELECT $1, t.id, $2, CASE t.name WHEN 'Riverside Lions' THEN 'home' ELSE 'away' END
         FROM teams t WHERE t.user_id = $2 AND t.name IN ('Riverside Lions', 'Harbour Tigers')`,
      [trip, user],
    );
    await db.query(
      `WITH pick AS (SELECT id FROM captures_all WHERE domain = 'general' AND user_id = $1 ORDER BY id LIMIT 60)
       UPDATE captures_all c SET trip_id = $2, domain = 'sports', tags = '{}' FROM pick WHERE c.id = pick.id`,
      [user, trip],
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
  await context.addInitScript((t) => {
    localStorage.setItem("lifer-theme", t);
    localStorage.setItem("lifer:viewMode", "sports");
    // The Beaver shell's mark, so Sports wears its own colour.
    (window as { __LIFER_APP__?: string }).__LIFER_APP__ = "beaver";
  }, theme);
  expect((await context.request.post("/api/auth/login", { headers: HEADERS, data: EXTREME_ACCOUNT })).ok()).toBe(true);
  return context;
}

const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

async function ids(context: BrowserContext) {
  const event = (await (await context.request.get("/api/sports/events?limit=1")).json()).items[0].tripId as string;
  const teams = (await (await context.request.get("/api/sports/teams")).json()).teams as { id: string; name: string }[];
  const lions = teams.find((x) => x.name === "Riverside Lions")!.id;
  const roster = (await (await context.request.get(`/api/sports/teams/${lions}/roster`)).json()).roster as {
    playerId: string;
    name: string;
  }[];
  return { event, lions, sam: roster.find((l) => l.name === "Sam Okafor")!.playerId };
}

async function eventTags(context: BrowserContext, event: string) {
  const photos = (await (await context.request.get(`/api/trips/${event}/photos`)).json()).items as { tags: string[] }[];
  return [...new Set(photos.flatMap((p) => p.tags))].sort();
}

test("tags a selection by =23= and by #23, the event's teams first, with Undo", async ({ browser }) => {
  const context = await signedIn(browser, "light");
  const page = await context.newPage();
  const { event } = await ids(context);
  await page.goto(`/sports/events/${event}`);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Select all" }).click();
  await page.getByRole("button", { name: "Add tag" }).click();
  const dialog = page.getByRole("dialog");
  const field = dialog.getByRole("textbox");

  // Lions and Tigers both have a 23: a code alone can't pick, so it adds the number only.
  await field.fill("=23=");
  await field.press("Enter");
  await expect(dialog.getByText("Number|23")).toBeVisible();
  // #3 offers the Tigers' 3, then 30 and others; picking one adds its player, number and team.
  await field.fill("#30");
  await expect(page.getByRole("option").first()).toHaveText("#30 Lion 30 (Riverside Lions)");
  await field.press("ArrowDown");
  await field.press("Enter");
  await expect(dialog.getByText("Player|Lion 30")).toBeVisible();
  await expect
    .poll(() => eventTags(context, event))
    .toEqual(["Number|23", "Number|30", "Player|Lion 30", "Team|Riverside Lions"]);

  // A code only one first-team player wears expands to all three tags.
  await field.fill("=299=");
  await field.press("Enter");
  await expect(dialog.getByText("Player|Lion 299")).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => eventTags(context, event)).toEqual([]);
  await context.close();
});

test("a 300-player roster pages, searches and keeps long names inside the window", async ({ browser }) => {
  const context = await signedIn(browser, "light", SIZES[0]);
  const page = await context.newPage();
  const { lions } = await ids(context);
  await page.goto(`/sports/teams/${lions}`);
  await expect(page.getByRole("link", { name: "#1 Lion 1", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Show 100 more/ })).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  await page.getByRole("textbox", { name: /Search players/ }).fill("okaf");
  await expect(page.getByRole("link", { name: "#23 Sam Okafor" })).toBeVisible();
  await page.goto("/sports/teams");
  await expect(page.getByRole("heading", { name: /Soccer/ })).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  await context.close();
});

for (const theme of THEMES) {
  for (const size of SIZES) {
    test(`${theme} ${size.width}`, async ({ browser }) => {
      const context = await signedIn(browser, theme, size);
      const page = await context.newPage();
      const shot = (name: string) => page.screenshot({ path: path.join(OUT, `${name}-${theme}-${size.width}.png`) });
      const { event, lions, sam } = await ids(context);

      await page.goto("/sports/teams");
      await expect(page.getByRole("link", { name: "Riverside Lions" })).toBeVisible();
      await page.waitForTimeout(500);
      await shot("teams");

      await page.goto(`/sports/teams/${lions}`);
      await expect(page.getByRole("link", { name: "#1 Lion 1", exact: true })).toBeVisible();
      await page.waitForTimeout(500);
      await shot("roster");

      await page.getByRole("button", { name: "Import roster" }).first().click();
      await page
        .getByRole("dialog")
        .getByRole("textbox")
        .fill("23 Jo Lindqvist\n77 New Player\n123456789 Too Long Number\n");
      await page.getByRole("button", { name: "Preview" }).click();
      await expect(page.getByRole("button", { name: /^Use / })).toBeVisible();
      await page.waitForTimeout(300);
      await shot("import-preview");
      await page.keyboard.press("Escape");

      await page.goto(`/sports/players/${sam}`);
      await expect(page.getByRole("heading", { name: "Teams and numbers" })).toBeVisible();
      await page.waitForTimeout(800);
      await shot("player");

      await page.goto(`/sports/events/${event}`);
      await page.getByRole("button", { name: "Select", exact: true }).click();
      await page.getByRole("button", { name: "Select all" }).click();
      await page.getByRole("button", { name: "Add tag" }).click();
      await page.getByRole("dialog").getByRole("textbox").fill("#2");
      await expect(page.getByRole("listbox").getByRole("option").first()).toBeVisible();
      await page.waitForTimeout(300);
      await shot("tag-suggestions");
      await page.getByRole("dialog").getByRole("textbox").fill("");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");

      await page.goto(`/sports/events/${event}`);
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(page.getByRole("complementary", { name: "Event details" })).toBeVisible();
      await page.waitForTimeout(300);
      await shot("event-teams");
      await context.close();
    });
  }
}
