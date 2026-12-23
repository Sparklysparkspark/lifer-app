// Every import running in the background (GET /imports/jobs), for the Import page's Running
// imports and the Activity tray: one poll shared by both, kept while either is on screen.
import { useSyncExternalStore } from "react";
import { api, apiPath, type ApiResponse } from "../api/client";
import { onAccountReset } from "./resource";

export type ImportJob = ApiResponse<"/imports/jobs">["jobs"][number];

const ACTIVE_MS = 1000;
const IDLE_MS = 5000;
const NONE: ImportJob[] = [];

let jobs: ImportJob[] = NONE;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let generation = 0;

onAccountReset(() => {
  generation++;
  jobs = NONE;
});

export const isActive = (j: ImportJob) => j.state !== "done" && j.state !== "failed";

function set(next: ImportJob[]): void {
  if (JSON.stringify(next) === JSON.stringify(jobs)) return;
  jobs = next.length === 0 ? NONE : next;
  listeners.forEach((l) => l());
}

async function poll(): Promise<void> {
  const mine = ++generation;
  if (timer) clearTimeout(timer);
  timer = null;
  // Offline first: a failed look keeps the last list rather than emptying it.
  await api
    .get("/imports/jobs")
    .then((r) => mine === generation && set(r.jobs))
    .catch(() => {});
  if (mine !== generation || listeners.size === 0) return;
  // Hidden and nothing running: wait for the window to come back (onVisible).
  if (document.hidden && !jobs.some(isActive)) return;
  timer = setTimeout(() => void poll(), jobs.some(isActive) ? ACTIVE_MS : IDLE_MS);
}

/** Looks again now, after starting, pausing or cancelling one. */
export function refreshImportJobs(): Promise<void> {
  return poll();
}

const onVisible = () => !document.hidden && void poll();

// Outside the hook: a new function each render would subscribe again, and look again, every render.
function subscribe(l: () => void): () => void {
  listeners.add(l);
  if (listeners.size === 1) {
    document.addEventListener("visibilitychange", onVisible);
    void poll();
  }
  return () => {
    listeners.delete(l);
    if (listeners.size === 0) document.removeEventListener("visibilitychange", onVisible);
    if (listeners.size === 0 && timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

export function useImportJobs(): ImportJob[] {
  return useSyncExternalStore(subscribe, () => jobs);
}

/** Pause, Resume, or Cancel (Clear once finished). Shown at once; the next look confirms it. */
export async function controlImportJob(id: string, action: "pause" | "resume" | "cancel"): Promise<void> {
  if (action === "cancel") {
    set(jobs.filter((j) => j.id !== id));
    await api.delete(apiPath("/imports/jobs/{id}", { id }));
  } else {
    set(jobs.map((j) => (j.id === id ? { ...j, state: action === "pause" ? "paused" : "running" } : j)));
    await api.post(apiPath(`/imports/jobs/{id}/${action}`, { id }));
  }
  await poll();
}
