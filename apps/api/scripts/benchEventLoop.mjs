// Preloaded into the API by bench-import.ts: the event loop's delay, served on its own port so the
// benchmark can reset and read it without going through the API's routes.
import { createServer } from "node:http";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { isMainThread } from "node:worker_threads";

const histogram = monitorEventLoopDelay({ resolution: 10 });
const ms = (ns) => Math.round(ns / 1e5) / 10;

// Worker threads inherit --import; only the API's own thread is measured.
if (isMainThread) histogram.enable();
if (isMainThread)
  createServer((req, res) => {
    if (req.url === "/reset") histogram.reset();
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        p50: ms(histogram.percentile(50)),
        p95: ms(histogram.percentile(95)),
        p99: ms(histogram.percentile(99)),
        max: ms(histogram.max),
      }),
    );
  })
    .listen(Number(process.env.BENCH_LOOP_PORT ?? 4399), "0.0.0.0")
    .unref();
