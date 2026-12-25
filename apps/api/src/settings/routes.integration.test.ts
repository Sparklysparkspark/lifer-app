// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// Settings routes on a server install: each one checks its input against its schema before the
// handler runs, and valid input still saves.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { itWildlifeAlone } from "../testSupport/testModes.js";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000731";
const TOKEN = "lifer_test_settings_routes_731";
const invalid = (pattern: RegExp) => ({ error: expect.stringMatching(pattern), code: "invalid_request" });

describe.skipIf(!url)("settings routes", () => {
  let app: FastifyInstance;
  let db: pg.Pool;
  let dataDir: string;
  let cookieName: string;

  const call = (method: "GET" | "POST" | "PUT", route: string, payload?: unknown, signedIn = true) =>
    app.inject({ method, url: route, payload: payload as object, cookies: signedIn ? { [cookieName]: TOKEN } : {} });
  const userRow = async () =>
    (
      await db.query(
        `SELECT hide_obscure_species, technical_diving, species_naming_styles, tips_seen, locale FROM users WHERE id = $1`,
        [USER],
      )
    ).rows[0];

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "lifer-settings-routes-"));
    process.env.DATABASE_URL = url;
    process.env.DATA_DIR = dataDir;
    process.env.APP_DATA_DIR = path.join(dataDir, "app-data");
    process.env.SINGLE_USER_MODE = "0";
    db = new pg.Pool({ connectionString: url });
    const { hashToken } = await import("../auth/session.js");
    ({ SESSION_COOKIE_NAME: cookieName } = await import("@lifer/core/config.js"));
    const { settingsRoutes } = await import("./routes.js");

    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM install_settings WHERE key = $1`, [`species_name_display:${USER}`]);
    await db.query(
      `INSERT INTO users (id, email, password_hash, hide_obscure_species, species_naming_styles)
       VALUES ($1, 'settings-routes@test', 'x', true, '{common}')`,
      [USER],
    );
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashToken(TOKEN),
      USER,
    ]);

    app = Fastify();
    await app.register(cookie);
    await app.register(settingsRoutes, { prefix: "/api" });
    await app.ready();
    // Over the default 10 seconds at times: the settings routes import the catalog and model modules.
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM install_settings WHERE key = $1`, [`species_name_display:${USER}`]);
    await db.end();
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("asks for a sign-in before it looks at the input", async () => {
    const res = await call("PUT", "/api/settings/hide-obscure-species", { enabled: "nope" }, false);
    expect(res.statusCode).toBe(401);
  });

  it("saves an on/off setting and answers with the saved value", async () => {
    const res = await call("PUT", "/api/settings/hide-obscure-species", { enabled: false });
    expect([res.statusCode, res.json()]).toEqual([200, { hideObscureSpecies: false }]);
    expect((await userRow()).hide_obscure_species).toBe(false);
  });

  it.each([
    ["a missing value", {}, /^Invalid body: enabled is required$/],
    ["a string for a boolean", { enabled: "true" }, /^Invalid body: enabled must be boolean$/],
    ["a number for a boolean", { enabled: 1 }, /^Invalid body: enabled must be boolean$/],
    ["an unknown field", { enabled: true, other: 1 }, /^Invalid body: unexpected field other$/],
  ])("refuses %s for an on/off setting, saving nothing", async (_name, payload, error) => {
    const res = await call("PUT", "/api/settings/technical-diving", payload);
    expect([res.statusCode, res.json()]).toEqual([400, invalid(error)]);
    expect((await userRow()).technical_diving).toBe(false);
  });

  it("refuses an on/off setting with no body at all", async () => {
    const res = await call("PUT", "/api/settings/technical-diving");
    expect(res.statusCode).toBe(400);
  });

  it("records each tip seen once, and Show tips again clears them", async () => {
    for (const id of ["import-keys", "viewer-keys", "import-keys"]) {
      expect((await call("POST", "/api/settings/tips/seen", { id })).statusCode).toBe(200);
    }
    expect((await call("GET", "/api/settings")).json()).toMatchObject({
      tipsEnabled: true,
      tipsSeen: ["import-keys", "viewer-keys"],
    });
    expect((await call("PUT", "/api/settings/tips", { enabled: false })).json()).toEqual({ tipsEnabled: false });
    const reset = await call("POST", "/api/settings/tips/reset");
    expect(reset.json()).toEqual({ tipsSeen: [], tipsEnabled: true });
    expect((await userRow()).tips_seen).toEqual([]);
  });

  it("refuses a tip id that isn't a plain slug", async () => {
    const res = await call("POST", "/api/settings/tips/seen", { id: "Bad Id!" });
    expect(res.statusCode).toBe(400);
  });

  it("saves species naming styles in order, without repeats", async () => {
    const res = await call("PUT", "/api/settings/species-naming-style", { styles: ["latin", "common", "latin"] });
    expect([res.statusCode, res.json()]).toEqual([200, { speciesNamingStyles: ["latin", "common"] }]);
    expect((await userRow()).species_naming_styles).toEqual(["latin", "common"]);
    expect((await call("PUT", "/api/settings/species-naming-style", { styles: [] })).statusCode).toBe(200);
  });

  it.each([
    ["an unknown style", { styles: ["common", "klingon"] }, /^Invalid body: styles\.1 must be one of common, latin/],
    ["a single style not in a list", { styles: "common" }, /^Invalid body: styles must be array$/],
    ["no styles", {}, /^Invalid body: styles is required$/],
  ])("refuses %s as naming styles", async (_name, payload, error) => {
    await call("PUT", "/api/settings/species-naming-style", { styles: ["common"] });
    const res = await call("PUT", "/api/settings/species-naming-style", payload);
    expect([res.statusCode, res.json()]).toEqual([400, invalid(error)]);
    expect((await userRow()).species_naming_styles).toEqual(["common"]);
  });

  const rule = (layout: string[], more: object = {}) => ({
    layout,
    topFolder: null,
    subfolder: true,
    volumeIds: [],
    multiDrive: "fill",
    keepFreeGb: 20,
    folder: null,
    ...more,
  });

  it("saves filing rules, each layout in order without repeats, and reads them back", async () => {
    const res = await call("PUT", "/api/settings/filing-rules", {
      edit: rule(["trip", "group", "species", "trip"]),
      raw: rule(["fixed:Wildlife", "year", "date:YYYYMMDD"], { topFolder: "RAW", subfolder: false }),
    });
    const saved = {
      edit: rule(["trip", "group", "species"]),
      raw: rule(["fixed:Wildlife", "year", "date:YYYYMMDD"], { topFolder: "RAW", subfolder: false }),
    };
    expect([res.statusCode, res.json()]).toEqual([200, { filingRules: saved }]);
    expect((await call("GET", "/api/settings")).json().filingRules).toEqual(saved);
    await call("PUT", "/api/settings/filing-rules", { edit: rule(["group", "species"]) });
  });

  it.each([
    ["an unknown level", { edit: rule(["group", "camera"]) }, "Unknown folder level"],
    ["a date with no date in it", { edit: rule(["date:--"]) }, "Unknown folder level"],
    ["a fixed folder that climbs out", { edit: rule(["fixed:.."]) }, "Unknown folder level"],
    ["a named level with an unknown token", { edit: rule(["name:{trip} {weather}"]) }, "Unknown folder level"],
    [
      "branches in a Wildlife rule",
      { edit: rule(["year"], { branches: [{ when: "trip", levels: ["trip"] }] }) },
      /^Branches/,
    ],
    ["a drive that isn't the user's", { edit: rule(["species"], { volumeIds: [USER] }) }, "Unknown drive"],
    [
      "a folder outside the library",
      { edit: rule(["species"], { folder: "/etc" }) },
      /access to that folder|Forbidden/,
    ],
  ])("refuses %s in a filing rule", async (_name, payload, error) => {
    const res = await call("PUT", "/api/settings/filing-rules", payload);
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.json().error).toMatch(error);
    expect((await call("GET", "/api/settings")).json().filingRules).toEqual({ edit: rule(["group", "species"]) });
  });

  itWildlifeAlone(
    "saves a mode's rules apart from Wildlife's, with branches and named levels, and refuses taxon levels there",
    async () => {
      const branches = [{ when: "event", levels: ["fixed:Events", "name:{event} {year}"] }];
      const general = { edit: rule(["name:{year}"], { branches }) };
      // Off: refused.
      expect((await call("PUT", "/api/settings/filing-rules", { ...general, mode: "general" })).statusCode).toBe(400);
      const { forgetModes } = await import("../lib/modes.js");
      await db.query(`UPDATE users SET modes = '{wildlife,general}' WHERE id = $1`, [USER]);
      forgetModes();
      try {
        // Before any are saved, General shows its first preset.
        expect((await call("GET", "/api/settings")).json().modeFilingRules.general.edit.layout).toEqual([
          "fixed:General",
          "name:{year}",
          "name:{date} {trip or place}",
        ]);
        const res = await call("PUT", "/api/settings/filing-rules", { ...general, mode: "general" });
        expect([res.statusCode, res.json()]).toEqual([200, { filingRules: general }]);
        const after = (await call("GET", "/api/settings")).json();
        expect(after.modeFilingRules).toEqual({ general });
        expect(after.filingRules).toEqual({ edit: rule(["group", "species"]) });
        const taxon = await call("PUT", "/api/settings/filing-rules", {
          edit: rule(["year", "species"]),
          mode: "general",
        });
        expect([taxon.statusCode, taxon.json().error]).toEqual([400, "Unknown folder level"]);
        const example = await call(
          "GET",
          `/api/settings/folder-layout/example?mode=general&layout=name:{year}&subfolder=false&branches=${encodeURIComponent(
            JSON.stringify(branches),
          )}`,
        );
        expect(example.json()).toEqual({
          path: path.join("2026", "IMG_4411.jpg"),
          sample: true,
          branches: [
            { when: "event", path: path.join("Events", "Christmas 2026", "IMG_4411.jpg") },
            { when: "other", path: path.join("2026", "IMG_4411.jpg") },
          ],
        });
      } finally {
        await db.query(`UPDATE users SET modes = '{wildlife}', mode_filing_rules = '{}' WHERE id = $1`, [USER]);
        forgetModes();
      }
    },
  );

  it.each([
    ["no levels", { edit: rule([]) }, /^Invalid body: edit\.layout must /],
    ["no edits rule", {}, /^Invalid body: edit is required$/],
  ])("refuses %s as filing rules", async (_name, payload, error) => {
    const res = await call("PUT", "/api/settings/filing-rules", payload);
    expect([res.statusCode, res.json()]).toEqual([400, invalid(error)]);
  });

  it("reads how picked folders are filed: RAWs by date under RAW, edits by group and species", async () => {
    const names = ["Filing Warbler", "Filing Lark", "Filing Owl", "Filing Wren"];
    const ids = names.map((_, i) => `eeeeeeee-0000-4000-8000-0000000007${40 + i}`);
    await db.query(`DELETE FROM species WHERE id = ANY($1::uuid[])`, [ids]);
    for (const [i, name] of names.entries())
      await db.query(
        `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class) VALUES ($1, $2, $3, $4, 'aves')`,
        [ids[i], 973140 + i, `Filingus ${i}`, name],
      );
    const root = path.join(dataDir, "Wildlife");
    const files = [
      ...["2024-05-12", "2024-05-13", "2024-06-01", "2024-07-04"].flatMap((d) =>
        [1, 2, 3].map((i) => path.join(root, "RAW", "2024", d, `IMG_${d}_${i}.CR3`)),
      ),
      ...names.flatMap((sp) => [1, 2, 3].map((i) => path.join(root, "Edits", "Birds", sp, `IMG_${sp}_${i}.jpg`))),
    ];
    for (const f of files) {
      mkdirSync(path.dirname(f), { recursive: true });
      writeFileSync(f, "");
    }
    const res = await call("POST", "/api/settings/filing-rules/detect", { folders: [root] });
    // A server hands back the folder's real path.
    const real = realpathSync(root);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ scanned: files.length, complete: true });
    const kind = (k: string) => body.kinds.find((x: { kind: string }) => x.kind === k);
    expect(kind("raw")).toMatchObject({
      verdict: "organized",
      rule: {
        layout: ["year", "date"],
        topFolder: "RAW",
        subfolder: false,
        volumeIds: [],
        multiDrive: "fill",
        keepFreeGb: 20,
        folder: real,
      },
    });
    expect(kind("raw").examples[0].startsWith(path.join(real, "RAW", "2024"))).toBe(true);
    expect(kind("edit")).toMatchObject({
      verdict: "organized",
      rule: { layout: ["group", "species"], topFolder: "Edits", folder: real },
    });
    expect((await call("POST", "/api/settings/filing-rules/detect", { folders: ["/etc"] })).statusCode).toBe(403);
    await db.query(`DELETE FROM species WHERE id = ANY($1::uuid[])`, [ids]);
  });

  it("shows a layout's example on a sample photo before there are any, and refuses unknown levels", async () => {
    const res = await call("GET", "/api/settings/folder-layout/example?layout=country,province,place,group,species");
    expect(res.json()).toEqual({
      path: path.join("Canada", "Alberta", "Pigeon Lake", "Birds", "American Robin", "Adjusted", "IMG_4411.jpg"),
      sample: true,
    });
    expect((await call("GET", "/api/settings/folder-layout/example?layout=year,date")).json().path).toBe(
      path.join("2025", "2025-06-14", "Adjusted", "IMG_4411.jpg"),
    );
    expect((await call("GET", "/api/settings/folder-layout/example?layout=group,camera")).statusCode).toBe(400);
    expect((await call("GET", "/api/settings/folder-layout/example?layout=year,name:{weather}")).statusCode).toBe(400);
  });

  it("still refuses aba_code when no pack has ABA codes, in the handler", async () => {
    const res = await call("PUT", "/api/settings/species-naming-style", { styles: ["aba_code"] });
    expect([res.statusCode, res.json()]).toEqual([
      400,
      { error: "No downloaded region has any ABA-coded species yet" },
    ]);
  });

  it("saves the View menu's species name choice in display order and reads it back", async () => {
    expect((await call("GET", "/api/settings")).json().speciesNameDisplay).toBeNull();
    const res = await call("PUT", "/api/settings/species-name-display", {
      main: "scientific",
      also: ["ebird", "other"],
    });
    const saved = { main: "scientific", also: ["other", "ebird"] };
    expect([res.statusCode, res.json()]).toEqual([200, { speciesNameDisplay: saved }]);
    expect((await call("GET", "/api/settings")).json().speciesNameDisplay).toEqual(saved);
    // Nothing below the main name is a choice too.
    const none = await call("PUT", "/api/settings/species-name-display", { main: "common", also: [] });
    expect(none.json()).toEqual({ speciesNameDisplay: { main: "common", also: [] } });
  });

  it.each([
    ["an unknown main name", { main: "latin", also: [] }],
    ["an unknown extra", { main: "common", also: ["klingon"] }],
    ["a repeated extra", { main: "common", also: ["aba", "aba"] }],
    ["a single extra not in a list", { main: "common", also: "aba" }],
    ["the earlier shape", { first: "common", second: "none" }],
    ["an extra field", { main: "common", also: [], font: "big" }],
  ])("refuses %s as the species name choice", async (_name, payload) => {
    const res = await call("PUT", "/api/settings/species-name-display", payload);
    expect([res.statusCode, res.json().code]).toEqual([400, "invalid_request"]);
    expect((await call("GET", "/api/settings")).json().speciesNameDisplay).toEqual({ main: "common", also: [] });
  });

  it("saves the interface language, null meaning automatic, and reads it back", async () => {
    expect((await call("GET", "/api/settings")).json().locale).toBeNull();
    const res = await call("PUT", "/api/settings/locale", { locale: "zh-Hans" });
    expect([res.statusCode, res.json()]).toEqual([200, { locale: "zh-Hans" }]);
    expect((await userRow()).locale).toBe("zh-Hans");
    expect((await call("GET", "/api/settings")).json().locale).toBe("zh-Hans");
    expect((await call("PUT", "/api/settings/locale", { locale: null })).json()).toEqual({ locale: null });
    expect((await userRow()).locale).toBeNull();
  });

  itWildlifeAlone("answers an existing account with Wildlife as its only mode, beside the other settings", async () => {
    const res = await call("GET", "/api/settings");
    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.json()).sort()).toEqual(
      [
        "abaCodesAvailable",
        "anyTaxaSearchEnabled",
        "catalogLoading",
        "catalogProgress",
        "dataDir",
        "deploymentMode",
        "fetchWithheldPhotos",
        "filingRules",
        "hideObscureSpecies",
        "libraryRoots",
        "locale",
        "modes",
        "modesChosen",
        "speciesNameDisplay",
        "speciesNamingStyles",
        "speciesSuggestEnabled",
        "technicalDiving",
        "tipsEnabled",
        "tipsSeen",
      ].sort(),
    );
    expect(res.json().modes).toEqual(["wildlife"]);
    expect(res.json().modesChosen).toBe(false);
    await db.query(`UPDATE users SET modes_changed_at = now() WHERE id = $1`, [USER]);
    expect((await call("GET", "/api/settings")).json().modesChosen).toBe(true);
    await db.query(`UPDATE users SET modes_changed_at = NULL WHERE id = $1`, [USER]);
  });

  it.each([
    ["a malformed tag", { locale: "english please" }],
    ["a missing value", {}],
    ["a number", { locale: 7 }],
  ])("refuses %s as the interface language", async (_name, payload) => {
    const res = await call("PUT", "/api/settings/locale", payload);
    expect([res.statusCode, res.json().code]).toEqual([400, "invalid_request"]);
  });

  it("checks the folder browser's query, keeping its own path checks", async () => {
    const roots = await call("GET", "/api/settings/browse-directory");
    expect(roots.statusCode).toBe(200);
    expect(roots.json()).toMatchObject({ path: null, parent: null });
    // An empty value means no path, like leaving it out.
    expect((await call("GET", "/api/settings/browse-directory?path=")).json()).toMatchObject({ path: null });
    const relative = await call("GET", "/api/settings/browse-directory?path=relative");
    expect([relative.statusCode, relative.json()]).toEqual([400, { error: "path must be absolute" }]);
    const twice = await call("GET", "/api/settings/browse-directory?path=/a&path=/b");
    expect([twice.statusCode, twice.json()]).toEqual([400, invalid(/^Invalid query: path must be string$/)]);
    // Outside the allowed roots is still refused by lib/allowedPaths.ts.
    expect((await call("GET", "/api/settings/browse-directory?path=/etc")).statusCode).toBe(403);
  });

  it("makes a new folder for the folder picker, only inside an allowed one", async () => {
    const res = await call("POST", "/api/settings/browse-directory/new-folder", { parent: dataDir, name: "Wildlife" });
    expect(res.statusCode).toBe(200);
    expect(existsSync(res.json().path)).toBe(true);
    // Already there: it's simply used.
    const again = await call("POST", "/api/settings/browse-directory/new-folder", {
      parent: dataDir,
      name: "Wildlife",
    });
    expect(again.json()).toEqual(res.json());
    for (const name of ["..", "a/b", "a\\b"]) {
      const bad = await call("POST", "/api/settings/browse-directory/new-folder", { parent: dataDir, name });
      expect(bad.statusCode).toBe(400);
    }
    const outside = await call("POST", "/api/settings/browse-directory/new-folder", { parent: "/etc", name: "x" });
    expect(outside.statusCode).toBe(403);
  });

  it("refuses a background value other than 1 for reorganizing", async () => {
    const res = await call("POST", "/api/settings/reorganize-originals?background=true");
    expect([res.statusCode, res.json()]).toEqual([400, invalid(/^Invalid query: background must be 1$/)]);
  });

  it("runs one Reorganize at a time, whether or not it's limited to a mode", async () => {
    // Holds the first run at its first query, so it's still running when the second asks.
    const hold = await db.connect();
    await hold.query("BEGIN");
    await hold.query("LOCK TABLE originals IN ACCESS EXCLUSIVE MODE");
    try {
      const first = await call("POST", "/api/settings/reorganize-originals?background=1&mode=general");
      expect(first.json()).toEqual({ started: true });
      const second = await call("POST", "/api/settings/reorganize-originals?background=1");
      expect([second.statusCode, second.json().error]).toEqual([409, "Photos are already being reorganized"]);
    } finally {
      await hold.query("ROLLBACK");
      hold.release();
    }
    while ((await call("GET", "/api/settings/reorganize-originals/status")).json().running)
      await new Promise((r) => setTimeout(r, 20));
  });

  it("answers desktop-only routes with 404 on a server, whatever the body", async () => {
    for (const [route, payload] of [["/api/settings/delete-local-library", { confirm: "yes" }]] as const) {
      const res = await call("POST", route, payload);
      expect([res.statusCode, res.json().code]).toEqual([404, "desktop_only"]);
    }
  });

  it("answers the asset routes, which take no input", async () => {
    const res = await call("GET", "/api/settings/map/status");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ downloaded: false });
    expect((await call("POST", "/api/settings/map/download/cancel", {})).json()).toEqual({ cancelled: false });
  });
});
