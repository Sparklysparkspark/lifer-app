// Import matching on a slow machine, in one command: N camera-sized JPEGs are checked by an API
// running in a Linux container pinned to a few cores and capped in memory (CPU-only, like a laptop
// without a usable GPU), while the client keeps asking the API for cheap pages as the screen does.
//
//   npx tsx apps/api/scripts/bench-import.ts --policy after --region <id> --models <dir>
//
// --policy before: the old screen, two full checks at a time in file order.
// --policy after: the import screen's match queue (apps/web/src/lib/matchQueue.ts): a quick pass
//   for every photo, then matching top-down at the pace the API asks for.
// Needs Docker, the lifer-bench-node image (node:22-slim plus perl) and Linux node_modules in the
// lb_nm_* volumes (npm ci run once in that image), a database with a catalog (--db) and the model
// files (--models, mounted read-only). Photos are made once under --work and reused.
// Reports time to the first identified row, the top screenful, rows scrolled to mid-run and all
// rows, plus API latency and event-loop delay during the run.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { createMatchQueue, type Pace } from "../../web/src/lib/matchQueue.js";

const { values: opts } = parseArgs({
  options: {
    policy: { type: "string", default: "after" },
    photos: { type: "string", default: "200" },
    cores: { type: "string", default: "2" },
    memory: { type: "string", default: "4g" },
    db: { type: "string", default: "lifer_bench" },
    region: { type: "string" },
    models: { type: "string" },
    work: { type: "string", default: path.join(process.env.TMPDIR ?? "/tmp", "lifer-bench-import") },
    "scroll-at": { type: "string", default: "20" },
    // Internal: the client half, run in a container sharing the API's network (desktop mode only
    // answers on its own loopback) so it never takes the API's cores.
    client: { type: "boolean", default: false },
  },
});
if (!opts.region || (!opts.client && !opts.models)) throw new Error("--region and --models are required");
const COUNT = Number(opts.photos);
const ROOT = path.resolve(import.meta.dirname, "../../..");
const PORT = 4398;
const LOOP_PORT = 4399;
const API = `http://127.0.0.1:${PORT}/api`;
const HEADERS = { "x-lifer-client": "1" };
// Rows on screen at once, and where the person scrolls to mid-run.
const SCREEN = 8;
const SCROLL_TO = Math.floor(COUNT * 0.6);
const CONTAINER = "lifer-bench-api";
// The source tree with Linux node_modules in volumes over the host's.
const SOURCE = [
  ["", "lb_nm_root"],
  ["apps/api/", "lb_nm_api"],
  ["packages/core/", "lb_nm_core"],
  ["packages/data-pipeline/", "lb_nm_dp"],
  ["apps/web/", "lb_nm_web"],
  ["apps/mobile/", "lb_nm_mobile"],
  ["packages/mcp/", "lb_nm_mcp"],
].flatMap(([dir, vol]) => ["-v", `${vol}:/src/${dir}node_modules`]);

// ---- photos -------------------------------------------------------------------------------------
async function makePhotos(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const fixtures = path.join(ROOT, "packages/core/src/species/__fixtures__/on-device-parity/photos");
  const sources = readdirSync(fixtures).filter((f) => f.endsWith(".jpg") && !f.includes("small-subject"));
  const start = Date.UTC(2026, 4, 1, 6, 0, 0);
  for (let i = 0; i < COUNT; i++) {
    const out = path.join(dir, `IMG_${String(i + 1).padStart(4, "0")}.jpg`);
    if (existsSync(out)) continue;
    // Faint noise makes every file unique and camera-sized; a minute apart keeps bursts apart.
    const noise = await sharp(Buffer.from(Array.from({ length: 400 * 300 * 3 }, () => Math.random() * 255)), {
      raw: { width: 400, height: 300, channels: 3 },
    })
      .resize(4000, 3000, { kernel: "nearest" })
      .png()
      .toBuffer();
    const taken = new Date(start + i * 60_000).toISOString().slice(0, 19).replace("T", " ").replace(/-/g, ":");
    await sharp(path.join(fixtures, sources[i % sources.length]))
      .resize(4000, 3000, { fit: "cover" })
      .composite([{ input: noise, blend: "soft-light" }])
      .withExif({ IFD0: { Make: "Bench", Model: "Bench" }, IFD2: { DateTimeOriginal: taken } } as never)
      .jpeg({ quality: 92 })
      .toFile(out);
  }
}

// ---- host: the API container, then the client container -----------------------------------------
function startApi(): void {
  execFileSync("docker", ["rm", "-f", CONTAINER], { stdio: "ignore" });
  const cores = Number(opts.cores);
  // Offline: startup downloads fail at once instead of competing with the run.
  const offline = [
    "PACK_INDEX_URL",
    "CATALOG_MANIFEST_URL",
    "MAP_DOWNLOAD_URL",
    "MAP_DETAIL_INDEX_URL",
    "RELIEF_DOWNLOAD_URL",
    "EMBEDDING_MODEL_URL",
    "SCENE_MODEL_URL",
  ].flatMap((k) => ["-e", `${k}=http://127.0.0.1:9/`]);
  const env = [
    `DATABASE_URL=postgres://lifer:lifer@host.docker.internal:5432/${opts.db}`,
    "SINGLE_USER_MODE=1",
    "LIFER_ALLOW_UNTOKENED_DESKTOP=1",
    "LIFER_GPU=off",
    "DATA_DIR=/data",
    "APP_DATA_DIR=/app-data",
    "LIFER_CACHE_DIR=/cache",
    `PORT=${PORT}`,
    `BENCH_LOOP_PORT=${LOOP_PORT}`,
    "LOG_LEVEL=warn",
  ].flatMap((e) => ["-e", e]);
  execFileSync(
    "docker",
    [
      "run",
      "-d",
      "--name",
      CONTAINER,
      `--cpuset-cpus=${Array.from({ length: cores }, (_, i) => i).join(",")}`,
      `--memory=${opts.memory}`,
      "-v",
      `${ROOT}:/src`,
      ...SOURCE,
      "--tmpfs",
      "/data",
      "--tmpfs",
      "/app-data",
      "--tmpfs",
      "/cache",
      "-v",
      `${path.resolve(opts.models!)}:/cache/models:ro`,
      ...env,
      ...offline,
      "-w",
      "/src/apps/api",
      "lifer-bench-node",
      "node",
      "--import",
      "tsx",
      "--import",
      "/src/apps/api/scripts/benchEventLoop.mjs",
      "src/index.ts",
    ],
    { stdio: "ignore" },
  );
}

async function host(): Promise<void> {
  const work = path.resolve(opts.work!);
  console.log(`Making ${COUNT} photos in ${work}/photos (kept for later runs)`);
  await makePhotos(path.join(work, "photos"));
  startApi();
  const passOn = ["policy", "photos", "region", "scroll-at"].flatMap((k) => [`--${k}`, String(opts[k as "policy"])]);
  try {
    execFileSync(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        `container:${CONTAINER}`,
        "-v",
        `${ROOT}:/src`,
        ...SOURCE,
        "-v",
        `${work}:/work`,
        "-w",
        "/src",
        "lifer-bench-node",
        "node",
        "--import",
        "tsx",
        "apps/api/scripts/bench-import.ts",
        ...passOn,
        "--cores",
        String(opts.cores),
        "--memory",
        String(opts.memory),
        "--work",
        "/work",
        "--client",
      ],
      { stdio: "inherit" },
    );
  } finally {
    execFileSync("docker", ["rm", "-f", CONTAINER], { stdio: "ignore" });
  }
}

// ---- client -------------------------------------------------------------------------------------
async function waitForApi(): Promise<void> {
  for (let i = 0; i < 600; i++) {
    const up = await fetch(`http://127.0.0.1:${PORT}/health`).then(
      (r) => r.ok,
      () => false,
    );
    if (up) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("The API didn't start");
}

async function upload(file: string): Promise<string> {
  const bytes = readFileSync(file);
  const b64 = (s: string) => Buffer.from(s).toString("base64");
  const created = await fetch(`${API}/uploads/tus`, {
    method: "POST",
    headers: {
      ...HEADERS,
      "Tus-Resumable": "1.0.0",
      "Upload-Length": String(bytes.length),
      "Upload-Metadata": `filename ${b64(path.basename(file))},filetype ${b64("image/jpeg")}`,
    },
  });
  if (created.status !== 201) throw new Error(`tus create ${created.status}`);
  const location = new URL(created.headers.get("location")!, API).toString();
  const sent = await fetch(location, {
    method: "PATCH",
    headers: {
      ...HEADERS,
      "Tus-Resumable": "1.0.0",
      "Upload-Offset": "0",
      "Content-Type": "application/offset+octet-stream",
    },
    body: bytes,
  });
  if (sent.status !== 204) throw new Error(`tus patch ${sent.status}`);
  return location.split("/").pop()!;
}

async function inspect(uploadId: string, stage: "quick" | null): Promise<{ pace?: Pace }> {
  const form = new FormData();
  form.append("uploadId", uploadId);
  form.append("regionId", opts.region!);
  form.append("cameraRegion", "1");
  if (stage) form.append("stage", stage);
  const res = await fetch(`${API}/uploads/inspect`, { method: "POST", headers: HEADERS, body: form });
  if (!res.ok) throw new Error(`inspect ${res.status}: ${await res.text()}`);
  return (await res.json()) as { pace?: Pace };
}

async function inPool<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) await fn(items[next++]);
    }),
  );
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]) : 0;
};

async function client(): Promise<void> {
  const work = path.resolve(opts.work!);
  const photoDir = path.join(work, "photos");
  const names = readdirSync(photoDir)
    .filter((f) => f.endsWith(".jpg"))
    .sort()
    .slice(0, COUNT);
  await waitForApi();
  // Startup work and model loading settle first, as they would long before an import.
  await fetch(`${API}/species/matching/warm`, {
    method: "POST",
    headers: { ...HEADERS, "content-type": "application/json" },
    body: JSON.stringify({ regionId: opts.region }),
  }).catch(() => {});
  await new Promise((r) => setTimeout(r, 45_000));
  await fetch(`http://127.0.0.1:${LOOP_PORT}/reset`);

  const t0 = performance.now();
  const at = () => performance.now() - t0;
  const identified = new Map<number, number>();
  const listed = new Map<number, number>();
  let scrolledAt: number | null = null;

  const latency: Record<"health" | "settings", number[]> = { health: [], settings: [] };
  let running = true;
  const pinger = (async () => {
    while (running) {
      for (const [k, url] of [
        ["health", `http://127.0.0.1:${PORT}/health`],
        ["settings", `${API}/settings`],
      ] as const) {
        const s = performance.now();
        await fetch(url, { headers: HEADERS })
          .then((r) => r.arrayBuffer())
          .catch(() => null);
        latency[k].push(performance.now() - s);
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  })();

  const uploads = new Map<number, Promise<string>>();
  const uploadOf = (i: number) => {
    if (!uploads.has(i)) uploads.set(i, upload(path.join(photoDir, names[i])));
    return uploads.get(i)!;
  };
  const scrollKeys = Array.from({ length: SCREEN }, (_, k) => SCROLL_TO + k);
  const scrollAfter = Number(opts["scroll-at"]) * 1000;

  if (opts.policy === "before") {
    const scroll = setTimeout(() => (scrolledAt = at()), scrollAfter);
    await inPool(
      names.map((_, i) => i),
      2,
      async (i) => {
        await inspect(await uploadOf(i), null);
        listed.set(i, at());
        identified.set(i, at());
      },
    );
    clearTimeout(scroll);
  } else {
    const queue = createMatchQueue<number>({
      order: (i) => i,
      quick: async (i) => {
        await inspect(await uploadOf(i), "quick");
        listed.set(i, at());
      },
      match: async (i) => {
        const res = await inspect(await uploadOf(i), null);
        identified.set(i, at());
        return res.pace ?? null;
      },
    });
    queue.add(names.map((_, i) => i));
    queue.show(Array.from({ length: SCREEN }, (_, k) => k));
    const scroll = setTimeout(() => {
      scrolledAt = at();
      queue.show(scrollKeys);
    }, scrollAfter);
    await queue.idle();
    clearTimeout(scroll);
  }

  running = false;
  await pinger;
  const loop = await (await fetch(`http://127.0.0.1:${LOOP_PORT}/`)).json();

  const sec = (ms: number) => Math.round(ms / 100) / 10;
  const top = Array.from({ length: SCREEN }, (_, k) => identified.get(k) ?? Infinity);
  const scrolled = scrollKeys.map((k) => identified.get(k) ?? Infinity);
  const all = Math.max(...identified.values());
  const result = {
    policy: opts.policy,
    photos: COUNT,
    cores: Number(opts.cores),
    memory: opts.memory,
    allListedSec: sec(Math.max(...listed.values())),
    firstIdentifiedSec: sec(Math.min(...identified.values())),
    topScreenIdentifiedSec: sec(Math.max(...top)),
    scrolledRowsWaitSec: scrolledAt == null ? null : sec(Math.max(...scrolled) - scrolledAt),
    allIdentifiedSec: sec(all),
    perPhotoSec: Math.round(all / COUNT / 10) / 100,
    healthMs: { p50: pct(latency.health, 50), p95: pct(latency.health, 95), max: pct(latency.health, 100) },
    settingsMs: { p50: pct(latency.settings, 50), p95: pct(latency.settings, 95), max: pct(latency.settings, 100) },
    eventLoopDelayMs: loop,
  };
  console.log(JSON.stringify(result, null, 2));
  writeFileSync(path.join(work, `result-${opts.policy}.json`), JSON.stringify(result, null, 2));
}

if (opts.client) await client();
else {
  process.on("SIGINT", () => {
    spawn("docker", ["rm", "-f", CONTAINER], { stdio: "ignore" });
    process.exit(130);
  });
  await host();
}
