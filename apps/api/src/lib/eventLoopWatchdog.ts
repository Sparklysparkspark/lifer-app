// Restarts Lifer when the main thread freezes (an endless loop, a native call that never
// returns). A separate thread warns after WARN_MS without a heartbeat, naming the requests in
// progress, then kills the process after the freeze limit so Docker or the desktop app restarts it.
// The worker writes straight to stderr, since its console output is relayed via the stuck thread.
// LIFER_FREEZE_RESTART_SECONDS sets the limit (default 120); 0 keeps only the warnings.
import { Worker } from "node:worker_threads";
import type { FastifyInstance } from "fastify";
import { log } from "@lifer/core/lib/log.js";

const WARN_MS = 15_000;
const DEFAULT_RESTART_SECONDS = 120;
const HEARTBEAT_MS = 1_000;
const IN_FLIGHT_BYTES = 8_192;
const MAX_LISTED_REQUESTS = 20;

// How long the main thread has gone without a heartbeat. The worker's own ticks run late only
// when the whole process was suspended, as when the computer sleeps, so a late tick restarts the
// count from the wake instead of reading the sleep as a freeze. Inlined into the worker.
export function makeStallClock(gapMs: number, start = Date.now()) {
  let lastTick = start;
  let resumedAt = 0;
  return (now: number, beat: number): number => {
    if (now - lastTick > gapMs) resumedAt = now;
    lastTick = now;
    return now - Math.max(beat, resumedAt);
  };
}

const WORKER_SOURCE = `
const { workerData } = require("node:worker_threads");
const { writeSync } = require("node:fs");
const beat = new BigInt64Array(workerData.beat);
const inFlightLength = new Int32Array(workerData.inFlight, 0, 1);
const inFlightBytes = new Uint8Array(workerData.inFlight, 4);
const paused = new Int32Array(workerData.paused);
const { warnMs, restartMs } = workerData;
const stalledFor = (${makeStallClock.toString()})(warnMs);
const log = (msg) => { try { writeSync(2, "[watchdog] " + msg + "\\n"); } catch {} };
const inFlight = () => {
  const len = Atomics.load(inFlightLength, 0);
  let list = [];
  try { list = JSON.parse(new TextDecoder().decode(inFlightBytes.slice(0, len)) || "[]"); } catch {}
  if (list.length === 0) return "none";
  const now = Date.now();
  return list.map(([method, url, startedAt]) => method + " " + url + " (" + Math.round((now - startedAt) / 1000) + "s)").join(", ");
};
let warned = false;
setInterval(() => {
  const stalledMs = stalledFor(Date.now(), Number(Atomics.load(beat, 0)));
  if (Atomics.load(paused, 0) > 0) { warned = false; return; }
  if (stalledMs < warnMs) { warned = false; return; }
  const seconds = Math.round(stalledMs / 1000);
  if (!warned) {
    warned = true;
    log("Lifer has been unresponsive for " + seconds + "s. Requests in progress: " + inFlight());
  }
  if (restartMs > 0 && stalledMs >= restartMs) {
    log("Still unresponsive after " + seconds + "s, restarting. Requests in progress: " + inFlight());
    process.kill(process.pid, "SIGKILL");
  }
}, 2000); // stays ref'd: an unref'd timer would let this thread exit at once
`;

// Shared with the worker so pauses work while this thread is blocked. Counted, so overlapping
// pauses only resume once all have ended.
const pausedBuffer = new SharedArrayBuffer(4);
const pausedCount = new Int32Array(pausedBuffer);
let touchBeat: (() => void) | null = null;

// For deliberate synchronous work that can legitimately hold the main thread past the freeze
// limit. A no-op before the watchdog has started.
export function pauseEventLoopWatchdog(): void {
  Atomics.add(pausedCount, 0, 1);
}

export function resumeEventLoopWatchdog(): void {
  // Fresh heartbeat first, so the worker doesn't read the stale one from before the pause.
  touchBeat?.();
  if (Atomics.sub(pausedCount, 0, 1) <= 0) Atomics.store(pausedCount, 0, 0);
}

export function isEventLoopWatchdogPaused(): boolean {
  return Atomics.load(pausedCount, 0) > 0;
}

export async function withWatchdogPaused<T>(fn: () => T | Promise<T>): Promise<T> {
  pauseEventLoopWatchdog();
  try {
    return await fn();
  } finally {
    resumeEventLoopWatchdog();
  }
}

export function startEventLoopWatchdog(app: FastifyInstance): void {
  const raw = process.env.LIFER_FREEZE_RESTART_SECONDS;
  const restartSeconds = raw === undefined || raw === "" ? DEFAULT_RESTART_SECONDS : Number(raw);
  const restartMs =
    Number.isFinite(restartSeconds) && restartSeconds > 0 ? Math.max(restartSeconds * 1000, WARN_MS * 2) : 0;

  const beatBuffer = new SharedArrayBuffer(8);
  const beat = new BigInt64Array(beatBuffer);
  const inFlightBuffer = new SharedArrayBuffer(4 + IN_FLIGHT_BYTES);
  const inFlightLength = new Int32Array(inFlightBuffer, 0, 1);
  const inFlightBytes = new Uint8Array(inFlightBuffer, 4);

  const touch = () => Atomics.store(beat, 0, BigInt(Date.now()));
  touch();
  touchBeat = touch;
  setInterval(touch, HEARTBEAT_MS).unref();

  // The requests in progress, kept where the worker can read them while this thread is stuck.
  const active = new Map<string, { method: string; url: string; startedAt: number }>();
  const encoder = new TextEncoder();
  const publish = () => {
    let listed = [...active.values()].slice(0, MAX_LISTED_REQUESTS);
    let bytes = encoder.encode(
      JSON.stringify(listed.map((r) => [r.method, r.url.split("?")[0].slice(0, 200), r.startedAt])),
    );
    // Oldest requests first, since those are the likeliest culprits; drop the newest until it fits.
    while (bytes.length > IN_FLIGHT_BYTES && listed.length > 0) {
      listed = listed.slice(0, -1);
      bytes = encoder.encode(
        JSON.stringify(listed.map((r) => [r.method, r.url.split("?")[0].slice(0, 200), r.startedAt])),
      );
    }
    inFlightBytes.set(bytes);
    Atomics.store(inFlightLength, 0, bytes.length);
  };
  app.addHook("onRequest", async (request) => {
    active.set(request.id, { method: request.method, url: request.url, startedAt: Date.now() });
    publish();
  });
  app.addHook("onResponse", async (request) => {
    active.delete(request.id);
    publish();
  });
  app.addHook("onRequestAbort", async (request) => {
    active.delete(request.id);
    publish();
  });

  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: { beat: beatBuffer, inFlight: inFlightBuffer, paused: pausedBuffer, warnMs: WARN_MS, restartMs },
  });
  worker.unref();
  worker.on("error", (err) => log.warn({ err }, "[watchdog] stopped"));
}
