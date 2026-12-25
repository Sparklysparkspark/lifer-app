// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Teams and players are facet tags with a roster behind them: applying, renaming and deleting keep
// the tags, the tables and the photo files in step, and every step has an Undo.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000002711";
const OTHER = "eeeeeeee-0000-4000-8000-000000002712";

vi.mock("../auth/session.js", () => {
  const asUser = async (request: { user?: unknown; headers: Record<string, unknown> }) => {
    request.user = { id: request.headers["x-user"] === "other" ? OTHER : USER, email: "teams@test" };
  };
  return { requireAuth: asUser, requireScope: () => asUser };
});

describe.skipIf(!url)("sports teams, players and rosters", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dir: string;
  let managed: string;
  let file: string;
  let plain: string;

  async function cleanup() {
    await db.query(`DELETE FROM originals WHERE capture_id IN (SELECT id FROM captures_all WHERE user_id = ANY($1))`, [
      [USER, OTHER],
    ]);
    await db.query(`DELETE FROM captures_all WHERE user_id = ANY($1)`, [[USER, OTHER]]);
    await db.query(`DELETE FROM users WHERE id = ANY($1)`, [[USER, OTHER]]);
  }

  async function addCapture(managedFile: string | null, fingerprint: string): Promise<string> {
    const c = await db.query<{ id: string }>(
      `INSERT INTO captures_all (user_id, domain, fingerprint) VALUES ($1, 'sports', $2) RETURNING id`,
      [USER, fingerprint],
    );
    if (managedFile) {
      await sharp({ create: { width: 16, height: 16, channels: 3, background: "#357" } })
        .jpeg()
        .toFile(managedFile);
      await db.query(
        `INSERT INTO originals (capture_id, kind, ref_type, ref, managed, content_hash, file_size) VALUES ($1, 'jpeg', 'path', $2, true, $3, 1)`,
        [c.rows[0].id, managedFile, fingerprint],
      );
    }
    return c.rows[0].id;
  }

  const tagsOf = async (id: string) =>
    (await db.query<{ tags: string[] }>(`SELECT tags FROM captures_all WHERE id = $1`, [id])).rows[0].tags;
  const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `/api${url}`, payload });

  async function keywords(): Promise<string> {
    const { readExifTags } = await import("../uploads/exif.js");
    return JSON.stringify((await readExifTags(file)) as unknown as Record<string, unknown>);
  }
  async function eventually(check: () => Promise<boolean>): Promise<void> {
    for (let i = 0; i < 100 && !(await check()); i++) await new Promise((r) => setTimeout(r, 50));
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    dir = mkdtempSync(path.join(tmpdir(), "lifer-sports-teams-"));
    process.env.DATA_DIR = dir;
    process.env.APP_DATA_DIR = path.join(dir, "app");
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES
         ($1, 'teams@test', 'x', '{wildlife,sports}'), ($2, 'teams-other@test', 'x', '{wildlife}')`,
      [USER, OTHER],
    );
    file = path.join(dir, "game.jpg");
    managed = await addCapture(file, "sports-teams-1");
    plain = await addCapture(null, "sports-teams-2");
    const { sportsTeamRoutes } = await import("./teamsRoutes.js");
    app = Fastify();
    await app.register(sportsTeamRoutes, { prefix: "/api" });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await cleanup();
    await db.end();
    const { closeExiftool } = await import("../uploads/exif.js");
    await closeExiftool();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it("is not there without Sports", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sports/teams", headers: { "x-user": "other" } });
    expect(res.statusCode).toBe(404);
  });

  it("applies, renames and deletes a team and player, with Undo, keeping tags, tables and files in step", async () => {
    const team = (await call("POST", "/sports/teams", { sport: "soccer", name: "Riverside Lions" })).json();
    expect((await call("POST", "/sports/teams", { sport: "soccer", name: "riverside lions" })).statusCode).toBe(409);
    expect((await call("POST", "/sports/teams", { sport: "soccer", name: "A|B" })).statusCode).toBe(400);
    const line = (await call("POST", `/sports/teams/${team.id}/roster`, { name: "Sam Lee", number: "23" })).json();
    expect(line).toMatchObject({ name: "Sam Lee", number: "23", seasonId: null });

    // A player brings their number and team.
    const applied = await call("POST", "/sports/apply", { captureIds: [managed, plain], playerId: line.playerId });
    expect(applied.statusCode).toBe(200);
    expect(applied.json().applied).toEqual([
      { captureId: expect.any(String), tags: ["Player|Sam Lee", "Number|23", "Team|Riverside Lions"] },
      { captureId: expect.any(String), tags: ["Player|Sam Lee", "Number|23", "Team|Riverside Lions"] },
    ]);
    expect(await tagsOf(managed)).toEqual(["Number|23", "Player|Sam Lee", "Team|Riverside Lions"]);
    const sources = await db.query(`SELECT DISTINCT source, state FROM capture_tag_sources WHERE capture_id = $1`, [
      managed,
    ]);
    expect(sources.rows).toEqual([{ source: "user", state: "confirmed" }]);

    // Undo of the apply takes exactly those tags off again.
    await db.query(`UPDATE captures_all SET tags = tags || '{keep me}' WHERE id = $1`, [plain]);
    expect((await call("POST", "/sports/apply/undo", applied.json())).json()).toEqual({ updated: 2 });
    expect(await tagsOf(plain)).toEqual(["keep me"]);
    expect(await tagsOf(managed)).toEqual([]);

    // A team already on the photo isn't joined by the roster's.
    await call("POST", "/sports/apply", { captureIds: [managed, plain], teamId: team.id });
    const other = (await call("POST", "/sports/teams", { sport: "soccer", name: "Harbor Hawks" })).json();
    await db.query(`UPDATE captures_all SET tags = '{Team|Harbor Hawks}' WHERE id = $1`, [plain]);
    await call("POST", "/sports/apply", { captureIds: [managed, plain], playerId: line.playerId });
    expect(await tagsOf(plain)).toEqual(["Number|23", "Player|Sam Lee", "Team|Harbor Hawks"]);

    // Rename reaches the photos' tags and the managed file's keywords.
    const renamed = await call("PATCH", `/sports/players/${line.playerId}`, { name: "Sam J Lee" });
    expect(renamed.json()).toEqual({ player: { id: line.playerId, name: "Sam J Lee" }, updated: 2 });
    expect(await tagsOf(managed)).toEqual(["Number|23", "Player|Sam J Lee", "Team|Riverside Lions"]);
    await eventually(async () => (await keywords()).includes("Player|Sam J Lee"));
    expect(await keywords()).toContain("Player|Sam J Lee");
    expect(await keywords()).not.toContain("Player|Sam Lee");
    // Undo of a rename is a rename back.
    await call("PATCH", `/sports/players/${line.playerId}`, { name: "Sam Lee" });
    await eventually(async () => (await keywords()).includes("Player|Sam Lee"));
    expect(await keywords()).toContain("Player|Sam Lee");
    expect((await call("PATCH", `/sports/teams/${other.id}`, { name: "Riverside Lions" })).statusCode).toBe(409);
    const teamRename = await call("PATCH", `/sports/teams/${team.id}`, { name: "Riverside Lions FC" });
    expect(teamRename.json()).toMatchObject({ team: { name: "Riverside Lions FC" }, updated: 1 });

    // Delete takes the team, its roster places and its tag; players keep theirs. Undo restores all three.
    const del = await call("DELETE", `/sports/teams/${team.id}`);
    expect(del.statusCode).toBe(200);
    expect(await tagsOf(managed)).toEqual(["Number|23", "Player|Sam Lee"]);
    expect((await db.query(`SELECT 1 FROM players WHERE id = $1`, [line.playerId])).rows).toHaveLength(1);
    const back = await call("POST", "/sports/restore", { kind: "team", removed: del.json().removed });
    expect(back.json()).toMatchObject({ updated: 1 });
    expect(await tagsOf(managed)).toEqual(["Number|23", "Player|Sam Lee", "Team|Riverside Lions FC"]);
    const roster = (await call("GET", `/sports/teams/${back.json().id}/roster`)).json().roster;
    expect(roster).toMatchObject([{ playerId: line.playerId, name: "Sam Lee", number: "23" }]);

    const delPlayer = await call("DELETE", `/sports/players/${line.playerId}`);
    expect(await tagsOf(plain)).toEqual(["Number|23", "Team|Harbor Hawks"]);
    await call("POST", "/sports/restore", { kind: "player", removed: delPlayer.json().removed });
    expect(await tagsOf(plain)).toEqual(["Number|23", "Player|Sam Lee", "Team|Harbor Hawks"]);
    expect((await call("GET", `/sports/teams/${back.json().id}/roster`)).json().roster).toMatchObject([
      { name: "Sam Lee", number: "23" },
    ]);
  });

  it("adds a player for a Player| tag that has none, once", async () => {
    await db.query(`UPDATE captures_all SET tags = tags || '{Player|Ana Ortiz}' WHERE id = $1`, [plain]);
    const first = (await call("GET", "/sports/players")).json().players;
    const second = (await call("GET", "/sports/players")).json().players;
    expect(first.filter((p: { name: string }) => p.name === "Ana Ortiz")).toHaveLength(1);
    expect(second).toEqual(first);
  });

  it("answers a player's teams and numbers and the events their photos are in", async () => {
    const team = (await call("POST", "/sports/teams", { sport: "soccer", name: "Hill Foxes" })).json();
    const line = (await call("POST", `/sports/teams/${team.id}/roster`, { name: "Kim Park", number: "7" })).json();
    const trip = await db.query<{ id: string }>(
      `INSERT INTO trips (user_id, name, source_folder, destination_folder, kind) VALUES ($1, 'Foxes v Hawks', '/nowhere', '/nowhere', 'event') RETURNING id`,
      [USER],
    );
    await db.query(`INSERT INTO sports_events (trip_id, user_id, sport) VALUES ($1, $2, 'soccer')`, [
      trip.rows[0].id,
      USER,
    ]);
    await db.query(`UPDATE captures_all SET trip_id = $2 WHERE id = $1`, [managed, trip.rows[0].id]);
    await call("POST", "/sports/apply", { captureIds: [managed, plain], playerId: line.playerId });
    const res = await call("GET", `/sports/players/${line.playerId}`);
    expect(res.json()).toEqual({
      player: { id: line.playerId, name: "Kim Park" },
      photoCount: 2,
      places: [{ teamId: team.id, team: "Hill Foxes", seasonId: null, season: null, number: "7", position: null }],
      events: [{ tripId: trip.rows[0].id, seasonId: null, photoCount: 1 }],
    });
    await db.query(`UPDATE captures_all SET trip_id = NULL WHERE id = $1`, [managed]);
    const other = await app.inject({
      method: "GET",
      url: `/api/sports/players/${line.playerId}`,
      headers: { "x-user": "other" },
    });
    expect(other.statusCode).toBe(404);
  });

  it("imports a 300-line roster, exports the same bytes, and names duplicate lines in the preview", async () => {
    const team = (await call("POST", "/sports/teams", { sport: "basketball", name: "Ridge Owls" })).json();
    const season = await db.query<{ id: string }>(
      `INSERT INTO seasons (user_id, sport, name) VALUES ($1, 'basketball', '2026 Spring') RETURNING id`,
      [USER],
    );
    const seasonId = season.rows[0].id;
    const text = Array.from({ length: 300 }, (_, i) => `${i + 1} Player ${i + 1}\n`).join("");
    const preview = await call("POST", `/sports/teams/${team.id}/roster/preview`, { format: "lines", text, seasonId });
    expect(preview.json().rows).toHaveLength(300);
    const saved = await call("POST", `/sports/teams/${team.id}/roster/import`, { format: "lines", text, seasonId });
    expect(saved.json()).toEqual({ saved: 300 });
    // Saving again changes nothing.
    expect(
      (await call("POST", `/sports/teams/${team.id}/roster/import`, { format: "lines", text, seasonId })).json(),
    ).toEqual({ saved: 0 });
    const out = await call("GET", `/sports/teams/${team.id}/roster/export?format=lines&seasonId=${seasonId}`);
    expect(out.headers["content-disposition"]).toContain("Ridge Owls.txt");
    expect(out.body).toBe(text);

    const csv =
      'number,name,team,season\n301,"Lee, Sam",Ridge Owls,2026 Spring\n302,\'=Odd Name,Ridge Owls,2026 Spring\n';
    await call("POST", `/sports/teams/${team.id}/roster/import`, { format: "csv", text: csv, seasonId });
    const csvOut = await call("GET", `/sports/teams/${team.id}/roster/export?format=csv&seasonId=${seasonId}`);
    expect(csvOut.body.split("\n").slice(-3)).toEqual([
      '301,"Lee, Sam",Ridge Owls,2026 Spring',
      "302,'=Odd Name,Ridge Owls,2026 Spring",
      "",
    ]);

    const dup = await call("POST", `/sports/teams/${team.id}/roster/preview`, {
      format: "lines",
      text: "4 Kai Moana\n5 Lou Park\n4 Ivy Chen\n",
    });
    expect(dup.json().problems).toEqual([{ line: 3, code: "duplicate_number" }]);

    const mixed = "number,name,team\n1,A One,Ridge Owls\n2,B Two,Harbor Hawks\n";
    const pick = await call("POST", `/sports/teams/${team.id}/roster/import`, { format: "csv", text: mixed });
    expect(pick.json().code).toBe("pick_team");
    const one = await call("POST", `/sports/teams/${team.id}/roster/import`, {
      format: "csv",
      text: mixed,
      team: "Harbor Hawks",
    });
    expect(one.json()).toEqual({ saved: 1 });

    // Another account's season can't be used.
    const theirs = await db.query<{ id: string }>(
      `INSERT INTO seasons (user_id, sport, name) VALUES ($1, 'basketball', 'Theirs') RETURNING id`,
      [OTHER],
    );
    const refused = await call("POST", `/sports/teams/${team.id}/roster`, { name: "Zed", seasonId: theirs.rows[0].id });
    expect(refused.statusCode).toBe(404);
  });

  it("offers a distinct name when two players share one, and flags shared names and worn numbers in a roster preview", async () => {
    const hawks = (await call("POST", "/sports/teams", { sport: "basketball", name: "Lake Hawks" })).json();
    const owls = (await call("POST", "/sports/teams", { sport: "basketball", name: "Bay Owls" })).json();
    const seasonId = (
      await db.query<{ id: string }>(
        `INSERT INTO seasons (user_id, sport, name) VALUES ($1, 'basketball', '2027 Fall') RETURNING id`,
        [USER],
      )
    ).rows[0].id;
    const alex = (
      await call("POST", `/sports/teams/${hawks.id}/roster`, { name: "Alex Smith", number: "5", seasonId })
    ).json();
    const jo = (
      await call("POST", `/sports/teams/${owls.id}/roster`, { name: "Jo Park", number: "9", seasonId })
    ).json();

    const clash = await call("PATCH", `/sports/players/${jo.playerId}`, { name: "Alex Smith" });
    expect(clash.statusCode).toBe(409);
    expect(clash.json()).toMatchObject({ code: "name_taken", suggestion: "Alex Smith (Bay Owls)" });

    // Adding by name on another team's roster asks first; samePlayer links the existing player.
    const asked = await call("POST", `/sports/teams/${owls.id}/roster`, { name: "Alex Smith", number: "7", seasonId });
    expect(asked.statusCode).toBe(409);
    expect(asked.json()).toMatchObject({ code: "name_taken", suggestion: "Alex Smith (Bay Owls)" });
    const moved = await call("POST", `/sports/teams/${owls.id}/roster`, {
      name: "Alex Smith",
      number: "7",
      seasonId,
      samePlayer: true,
    });
    expect(moved.json().playerId).toBe(alex.playerId);
    // Once on this team, the name adds without asking.
    const again = await call("POST", `/sports/teams/${owls.id}/roster`, { name: "Alex Smith", number: "8", seasonId });
    expect(again.json().playerId).toBe(alex.playerId);
    await call("DELETE", `/sports/roster/${moved.json().id}`);

    const preview = () =>
      call("POST", `/sports/teams/${owls.id}/roster/preview`, {
        format: "lines",
        text: "9 Kim Lee\n12 Alex Smith\n",
        seasonId,
      });
    expect((await preview()).json().problems).toEqual([
      { line: 1, code: "number_taken" },
      { line: 2, code: "name_taken", suggestion: "Alex Smith (Bay Owls)" },
    ]);
    // With the team's form taken, the number is next.
    await call("PATCH", `/sports/players/${jo.playerId}`, { name: "Alex Smith (Bay Owls)" });
    expect((await preview()).json().problems).toEqual([
      { line: 1, code: "number_taken" },
      { line: 2, code: "name_taken", suggestion: "Alex Smith (12)" },
    ]);

    // Undo of a delete whose name was taken meanwhile is offered a distinct name too.
    const { removed } = (await call("DELETE", `/sports/players/${alex.playerId}`)).json();
    await call("POST", `/sports/teams/${owls.id}/roster`, { name: "Alex Smith", number: "12", seasonId });
    const back = await call("POST", "/sports/restore", { kind: "player", removed });
    expect(back.statusCode).toBe(409);
    expect(back.json()).toMatchObject({ suggestion: "Alex Smith (Lake Hawks)" });
  });
});
