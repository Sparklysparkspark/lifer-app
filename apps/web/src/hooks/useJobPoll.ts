import { useCallback, useEffect, useRef, useState } from "react";
import type { JobStatus } from "@lifer/shared";
import { api, ApiError } from "../api/client";
import { errorMessage } from "../lib/errorMessage";
import { useLatest } from "./useLatest";

export interface JobPollOptions<S> {
  // Poll cadence while the job is running.
  intervalMs?: number;
  // Poll cadence while idle, to notice a job started elsewhere. null stops polling when idle
  // (refresh() or start() wakes it up again).
  idleIntervalMs?: number | null;
  // false skips polling entirely (e.g. the job only matters after the user starts it here).
  enabled?: boolean;
  // Fires once when a run this hook saw running stops (success, error or cancel).
  onFinish?: (status: S) => void;
}

export interface JobPoll<S> {
  status: S | null;
  // Set when the status endpoint itself can't be reached (404 outside desktop mode, offline).
  loadError: string | null;
  // Set when start() or cancel() fails.
  actionError: string | null;
  starting: boolean;
  cancelling: boolean;
  refresh: () => Promise<S | null>;
  // POSTs to startUrl, then polls. A 409 (already running) just resumes polling.
  start: (startUrl: string, body?: unknown) => Promise<boolean>;
  // POSTs to cancelUrl. The next poll picks up the cancelled state.
  cancel: (cancelUrl: string) => Promise<void>;
  clearActionError: () => void;
}

// Keep polling through a transient failure mid-run; otherwise follow the idle cadence, paused while
// the window is hidden. A 404 means the endpoint doesn't exist here, and waiting won't turn it into a 200.
export function nextPollDelay(opts: {
  notFound: boolean;
  running: boolean;
  intervalMs: number;
  idleIntervalMs: number | null;
  hidden?: boolean;
}): number | null {
  if (opts.notFound) return null;
  if (opts.running) return opts.intervalMs;
  return opts.hidden ? null : opts.idleIntervalMs;
}

// Polls a JobStatus endpoint while its job runs. Late responses after unmount or a URL change are
// dropped, so nothing sets state on an unmounted component.
export function useJobPoll<S extends JobStatus<unknown> = JobStatus<unknown>>(
  statusUrl: string | null,
  options: JobPollOptions<S> = {},
): JobPoll<S> {
  const { intervalMs = 1000, idleIntervalMs = null, enabled = true } = options;
  const [status, setStatus] = useState<S | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const onFinishRef = useLatest(options.onFinish);
  // Bumped on unmount/URL change so in-flight responses from an old session are ignored.
  const session = useRef(0);
  // Bumped per poll so only the newest poll schedules the next one.
  const pollSeq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wasRunning = useRef(false);
  const live = enabled && statusUrl != null;
  // Read at call time: a start() from the render before polling was enabled (both set in one
  // handler) still polls once it is.
  const liveRef = useLatest(live);

  const poll = useCallback((): Promise<S | null> => {
    // Named so the timer can schedule the next round of this same poll.
    async function run(): Promise<S | null> {
      if (!liveRef.current || !statusUrl) return null;
      const mySession = session.current;
      const mySeq = ++pollSeq.current;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      let next: S | null = null;
      let notFound = false;
      try {
        next = await api.get<S>(statusUrl);
        if (mySession !== session.current) return null;
        setStatus(next);
        setLoadError(null);
        if (wasRunning.current && !next.running) onFinishRef.current?.(next);
        wasRunning.current = next.running;
      } catch (err) {
        if (mySession !== session.current) return null;
        setLoadError(errorMessage(err, "Couldn't reach the server"));
        notFound = err instanceof ApiError && err.status === 404;
      }
      if (mySession === session.current && mySeq === pollSeq.current) {
        const running = next ? next.running : wasRunning.current;
        const delay = nextPollDelay({ notFound, running, intervalMs, idleIntervalMs, hidden: document.hidden });
        if (delay != null) timer.current = setTimeout(() => void run(), delay);
      }
      return next;
    }
    return run();
  }, [liveRef, statusUrl, intervalMs, idleIntervalMs, onFinishRef]);

  useEffect(() => {
    if (!live) return;
    // Only this effect's cleanup moves the session on, so it can bump from the value it started
    // with; responses still in flight then see a newer session and are dropped.
    const mySession = session.current;
    void poll();
    // Back from hidden: look once now, which restarts the idle cadence.
    const onVisible = () => idleIntervalMs != null && !document.hidden && void poll();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      session.current = mySession + 1;
      wasRunning.current = false;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [live, poll, idleIntervalMs]);

  const start = useCallback(
    async (startUrl: string, body?: unknown): Promise<boolean> => {
      const mySession = session.current;
      setStarting(true);
      setActionError(null);
      try {
        await api.post(startUrl, body ?? {});
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 409)) {
          console.error(err);
          if (mySession === session.current) {
            setActionError(errorMessage(err, "Couldn't start"));
            setStarting(false);
          }
          return false;
        }
      }
      // Seen as running from here on, so onFinish fires even if the job ends before the next poll.
      wasRunning.current = true;
      await poll();
      if (mySession === session.current) setStarting(false);
      return true;
    },
    [poll],
  );

  const cancel = useCallback(
    async (cancelUrl: string) => {
      const mySession = session.current;
      setCancelling(true);
      try {
        await api.post(cancelUrl, {});
        await poll();
      } catch (err) {
        console.error(err);
        if (mySession === session.current) setActionError(errorMessage(err, "Couldn't cancel"));
      } finally {
        if (mySession === session.current) setCancelling(false);
      }
    },
    [poll],
  );

  const clearActionError = useCallback(() => setActionError(null), []);

  return { status, loadError, actionError, starting, cancelling, refresh: poll, start, cancel, clearActionError };
}
