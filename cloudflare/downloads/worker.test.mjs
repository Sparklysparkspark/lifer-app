import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { isBot, isCounted, parsePath, visitorHash } from "./worker.js";

test("only release asset paths pass", () => {
  assert.deepEqual(parsePath("/v0.12.0/Lifer-macos-arm64.zip"), { tag: "v0.12.0", file: "Lifer-macos-arm64.zip" });
  assert.deepEqual(parsePath("/v1.0.0-beta.1/Lifer_1.0.0_amd64.AppImage"), {
    tag: "v1.0.0-beta.1",
    file: "Lifer_1.0.0_amd64.AppImage",
  });
  for (const bad of [
    "/",
    "/v0.12.0",
    "/latest/x.zip",
    "/v0.12.0/../x",
    "/v0.12.0/a/b.zip",
    "//evil.com/x",
    "/v0.12.0/.x",
  ])
    assert.equal(parsePath(bad), null, bad);
});

test("only the app's installers are counted", () => {
  for (const file of [
    "Lifer-macos-arm64.zip",
    "Lifer_0.12.2_x64-setup.exe",
    "Lifer_0.12.2_amd64.AppImage",
    "Lifer-linux-x64.flatpak",
  ])
    assert.equal(isCounted(file), true, file);
  for (const file of ["SHA256SUMS", "latest.json", "x7f3k.zip", "Lifer-aarch64.app.tar.gz.sig"])
    assert.equal(isCounted(file), false, file);
});

test("bots and scripts aren't counted", () => {
  assert.equal(isBot("Mozilla/5.0 (Macintosh) Safari/605.1.15"), false);
  for (const ua of ["", null, "Googlebot/2.1", "curl/8.4", "Slackbot-LinkExpanding"]) assert.equal(isBot(ua), true, ua);
});

test("the same visitor hashes the same within a day and differently with a new salt", async () => {
  const a = await visitorHash("s1", "1.2.3.4", "UA", "f.zip");
  assert.equal(a, await visitorHash("s1", "1.2.3.4", "UA", "f.zip"));
  assert.notEqual(a, await visitorHash("s2", "1.2.3.4", "UA", "f.zip"));
  assert.match(a, /^[0-9a-f]{64}$/);
});

test("redirects to the GitHub file even when counting fails", async () => {
  const waits = [];
  const res = await worker.fetch(
    new Request("https://dl.liferwildlife.com/v0.12.0/Lifer_0.12.0_x64-setup.exe", {
      headers: { "user-agent": "Mozilla/5.0 Chrome/130" },
    }),
    { DB: null },
    { waitUntil: (p) => waits.push(p) },
  );
  assert.equal(res.status, 302);
  assert.equal(
    res.headers.get("location"),
    "https://github.com/Sparklysparkspark/lifer-app/releases/download/v0.12.0/Lifer_0.12.0_x64-setup.exe",
  );
  await Promise.all(waits);
  assert.equal((await worker.fetch(new Request("https://dl.liferwildlife.com/nope"), {}, {})).status, 404);
});

// GitHub's release download answers: a redirect for a real asset, 404 for anything else.
const REAL = new Set(["Lifer-macos-arm64.zip", "Lifer_0.12.0_amd64.deb", "Lifer_0.12.0_x64-setup.exe"]);
const heads = [];
globalThis.fetch = async (url, init) => {
  heads.push({ url, method: init?.method });
  return new Response(null, { status: REAL.has(url.split("/").pop()) ? 302 : 404 });
};

// D1's API over Node's SQLite, enough for the worker.
async function fakeD1() {
  const { DatabaseSync } = await import("node:sqlite");
  const { readFileSync } = await import("node:fs");
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return { prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())), raw: db };
}

test("counts every download and each visitor once per file per day, keeping no hashes from earlier days", async () => {
  const DB = await fakeD1();
  const get = async (ua, ip, file = "Lifer-macos-arm64.zip") => {
    const waits = [];
    const req = new Request(`https://dl.liferwildlife.com/v0.12.0/${file}`, {
      headers: { "user-agent": ua, "cf-connecting-ip": ip },
    });
    await worker.fetch(req, { DB }, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  };
  DB.raw.exec(`INSERT INTO salts VALUES ('2000-01-01', 'old'); INSERT INTO visitors VALUES ('2000-01-01', 'f', 'h')`);
  await get("Mozilla/5.0 A", "1.1.1.1");
  await get("Mozilla/5.0 A", "1.1.1.1");
  await get("Mozilla/5.0 B", "2.2.2.2");
  await get("Googlebot", "3.3.3.3");
  await get("Mozilla/5.0 A", "1.1.1.1", "Lifer_0.12.0_amd64.deb");
  await get("Mozilla/5.0 A", "1.1.1.1", "Lifer-a1.dmg");
  const rows = DB.raw.prepare("SELECT file, downloads, uniques FROM downloads ORDER BY file").all();
  assert.deepEqual(
    rows.map((r) => ({ ...r })),
    [
      { file: "Lifer-macos-arm64.zip", downloads: 3, uniques: 2 },
      { file: "Lifer_0.12.0_amd64.deb", downloads: 1, uniques: 1 },
    ],
  );
  assert.equal(DB.raw.prepare("SELECT count(*) AS n FROM salts WHERE day = '2000-01-01'").get().n, 0);
  assert.equal(DB.raw.prepare("SELECT count(*) AS n FROM visitors WHERE day = '2000-01-01'").get().n, 0);
  assert.equal(DB.raw.prepare("SELECT count(*) AS n FROM visitors").get().n, 3);
  assert.ok(heads.some((h) => h.method === "HEAD" && h.url.endsWith("/v0.12.0/Lifer-a1.dmg")));
});
