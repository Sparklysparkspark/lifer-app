// dl.liferwildlife.com: counts an app download, then sends the browser on to the file on GitHub.
// /<tag>/<file> redirects to that release asset. Only this repo's releases, so it can't be used
// as an open redirect. The download never waits on, or fails because of, the counting.
//
// Privacy: no cookies and no IP address stored. A visitor is counted once per file per day by a
// hash of their IP address and browser with a random salt that's made fresh each day. The first
// download of a later day deletes it along with that day's hashes, so a past count can't be traced
// back to anyone.

const RELEASES = "https://github.com/Sparklysparkspark/lifer-app/releases";
const PATH = /^\/(v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\/([0-9A-Za-z][0-9A-Za-z._+-]{0,120})$/;
// Only the app's own installers are counted; the asset must also exist (see assetExists).
const COUNTED = /^Lifer[-_][0-9A-Za-z._+-]*\.(zip|exe|msi|dmg|deb|rpm|AppImage|flatpak)$/;
// Link checkers, crawlers and scripts follow the link without being a person downloading.
const BOT = /bot|crawl|spider|slurp|preview|curl|wget|python|httpclient|go-http|java\/|headless/i;

/** The release asset a path asks for, or null. */
export function parsePath(pathname) {
  const m = PATH.exec(pathname);
  if (!m || m[2].includes("..")) return null;
  return { tag: m[1], file: m[2] };
}

export function isCounted(file) {
  return COUNTED.test(file);
}

export function isBot(userAgent) {
  return !userAgent || BOT.test(userAgent);
}

export async function visitorHash(salt, ip, userAgent, file) {
  const data = new TextEncoder().encode(`${salt}|${ip}|${userAgent}|${file}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Today's salt, made on the day's first download. Older salts and visitor hashes go with it. */
async function saltFor(db, day) {
  const row = await db.prepare("SELECT salt FROM salts WHERE day = ?").bind(day).first();
  if (row) return row.salt;
  const salt = crypto.randomUUID();
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO salts (day, salt) VALUES (?, ?)").bind(day, salt),
    db.prepare("DELETE FROM salts WHERE day < ?").bind(day),
    db.prepare("DELETE FROM visitors WHERE day < ?").bind(day),
  ]);
  // Another request may have made it first.
  return (await db.prepare("SELECT salt FROM salts WHERE day = ?").bind(day).first()).salt;
}

/** GitHub answers a real release asset with a redirect to its storage, and a made-up one with 404. */
async function assetExists(url) {
  const res = await fetch(url, { method: "HEAD", redirect: "manual" });
  return res.status === 302 || res.ok;
}

async function record(db, request, { tag, file }, url) {
  if (!(await assetExists(url))) return;
  const day = new Date().toISOString().slice(0, 10);
  const country = request.cf?.country ?? "XX";
  const salt = await saltFor(db, day);
  const ip = request.headers.get("cf-connecting-ip") ?? "";
  const visitor = await visitorHash(salt, ip, request.headers.get("user-agent") ?? "", file);
  const fresh = await db
    .prepare("INSERT OR IGNORE INTO visitors (day, file, visitor) VALUES (?, ?, ?)")
    .bind(day, file, visitor)
    .run();
  const unique = fresh.meta.changes > 0 ? 1 : 0;
  await db
    .prepare(
      `INSERT INTO downloads (day, tag, file, country, downloads, uniques) VALUES (?, ?, ?, ?, 1, ?)
       ON CONFLICT (day, tag, file, country) DO UPDATE SET downloads = downloads + 1, uniques = uniques + excluded.uniques`,
    )
    .bind(day, tag, file, country, unique)
    .run();
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/") return Response.redirect("https://liferwildlife.com/download", 302);
    const asset = parsePath(url.pathname);
    if (!asset) return new Response("Not found", { status: 404 });
    const location = `${RELEASES}/download/${asset.tag}/${asset.file}`;
    if (request.method === "GET" && isCounted(asset.file) && !isBot(request.headers.get("user-agent"))) {
      ctx.waitUntil(record(env.DB, request, asset, location).catch((err) => console.error("count failed", err)));
    }
    return new Response(null, {
      status: 302,
      headers: { Location: location, "Cache-Control": "no-store" },
    });
  },
};
