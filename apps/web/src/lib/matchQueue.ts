// The import screen's checks, in the order the person sees them. Every photo first gets the quick
// check (preview, EXIF, duplicate), so the whole list is in place fast; then species matching runs
// top-down, the rows on screen or opened first. Matching runs one at a time on a slow machine (the
// API says so, or a match took long) and two at a time otherwise. Pure, so the benchmark
// (apps/api/scripts/bench-import.ts) runs the same queue.

/** The API's read of its own speed (POST /uploads/inspect's `pace`). */
export type Pace = "slow" | "normal";

// Quick checks are light (EXIF, a hash lookup), so a few run at once.
const QUICK_SLOTS = 4;
const MATCH_SLOTS: Record<Pace, number> = { slow: 1, normal: 2 };
// A match this long means a slow machine even if the API thinks otherwise (a busy server).
const SLOW_MATCH_MS = 5000;

export interface MatchQueue<K> {
  /** New photos: a quick check, then matching. */
  add(keys: K[]): void;
  /** Photos to match again (another region), with no quick check. */
  rematch(keys: K[]): void;
  /** What the person is looking at now (rows on screen, the photo opened): first in line. */
  show(keys: K[]): void;
  /** Photos gone from the import, or being imported: dropped where they wait. */
  remove(keys: K[]): void;
  /** Resolves when nothing waits or runs. */
  idle(): Promise<void>;
  /** Starts nothing new (what runs finishes) until resumed; frees the CPU or GPU meanwhile. */
  pause(): void;
  resume(): void;
  /** For good, when the page goes: nothing left waiting ever starts. */
  stop(): void;
}

export function createMatchQueue<K>(opts: {
  /** The photo's place in the list; lower goes first. Read each time, as the list reorders. */
  order: (key: K) => number;
  quick: (key: K) => Promise<void>;
  /** Returns the API's pace, when it gave one. */
  match: (key: K) => Promise<Pace | null>;
  /** Matching goes no further than this many photos past the lowest one on screen, so a folder
   *  of thousands only matches what the person is near. Infinity matches everything. */
  ahead?: number;
}): MatchQueue<K> {
  const ahead = opts.ahead ?? Infinity;
  let paused = false;
  let stopped = false;
  const quickWaiting = new Set<K>();
  const matchWaiting = new Set<K>();
  // Matching waits for a photo's own quick check, which may reorder the list it sits in.
  const quickRunning = new Set<K>();
  let shown: K[] = [];
  let pace: Pace = "slow";
  let quickBusy = 0;
  let matchBusy = 0;
  let idleWaiters: Array<() => void> = [];

  const first = (from: Set<K>, allowed: (k: K) => boolean): K | undefined => {
    for (const k of shown) if (from.has(k) && allowed(k)) return k;
    let best: K | undefined;
    let bestOrder = Infinity;
    for (const k of from) {
      if (!allowed(k)) continue;
      const o = opts.order(k);
      if (o < bestOrder) [best, bestOrder] = [k, o];
    }
    return best;
  };

  function pump(): void {
    if (stopped) return;
    while (!paused && quickBusy < QUICK_SLOTS) {
      const k = first(quickWaiting, () => true);
      if (k === undefined) break;
      quickWaiting.delete(k);
      quickRunning.add(k);
      quickBusy++;
      void opts
        .quick(k)
        .catch(() => {})
        .finally(() => {
          quickBusy--;
          quickRunning.delete(k);
          pump();
        });
    }
    const onScreen = new Set(shown);
    // Until every photo has had its quick check, only rows on screen are matched: the rest of the
    // list isn't in its final order yet.
    const listSettled = quickWaiting.size === 0 && quickRunning.size === 0;
    const lastSeen = shown.length > 0 && ahead < Infinity ? Math.max(...shown.map(opts.order)) : -Infinity;
    const near = (k: K) => lastSeen === -Infinity || opts.order(k) <= lastSeen + ahead;
    const ready = (k: K) =>
      !quickWaiting.has(k) && !quickRunning.has(k) && (onScreen.has(k) || (listSettled && near(k)));
    while (!paused && matchBusy < MATCH_SLOTS[pace]) {
      const k = first(matchWaiting, ready);
      if (k === undefined) break;
      matchWaiting.delete(k);
      matchBusy++;
      const started = performance.now();
      void opts
        .match(k)
        .then((said) => {
          const slow = said === "slow" || performance.now() - started > SLOW_MATCH_MS;
          pace = slow ? "slow" : (said ?? pace);
        })
        .catch(() => {})
        .finally(() => {
          matchBusy--;
          pump();
        });
    }
    if (quickBusy + matchBusy + quickWaiting.size + matchWaiting.size === 0) {
      const waiters = idleWaiters;
      idleWaiters = [];
      waiters.forEach((w) => w());
    }
  }

  return {
    add(keys) {
      for (const k of keys) {
        quickWaiting.add(k);
        matchWaiting.add(k);
      }
      pump();
    },
    rematch(keys) {
      for (const k of keys) matchWaiting.add(k);
      pump();
    },
    show(keys) {
      shown = keys;
      pump();
    },
    remove(keys) {
      for (const k of keys) {
        quickWaiting.delete(k);
        matchWaiting.delete(k);
      }
      pump();
    },
    idle() {
      return new Promise((resolve) => {
        idleWaiters.push(resolve);
        pump();
      });
    },
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
      pump();
    },
    stop() {
      stopped = true;
      quickWaiting.clear();
      matchWaiting.clear();
    },
  };
}
