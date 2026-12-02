// How fast this machine matches species, sent with every import check so the import screen sends
// one photo at a time when it's slow (apps/web/src/lib/matchQueue.ts): the models on the CPU of a
// machine with few cores or little memory, or recent photos taking long whatever the hardware.
import os from "node:os";
import { currentPlan } from "@lifer/core/species/acceleration.js";

export type Pace = "slow" | "normal";

const SLOW_PHOTO_MS = 3000;
const FEW_CORES = 4;
const LITTLE_MEMORY = 8 * 1024 ** 3;

let recentMs: number | null = null;

/** A full check's time, models included. Recent photos count most. */
export function noteMatchTime(ms: number): void {
  recentMs = recentMs == null ? ms : recentMs * 0.7 + ms * 0.3;
}

export interface PaceFacts {
  gpu: boolean;
  cores: number;
  memoryBytes: number;
  recentMs: number | null;
}

function facts(): PaceFacts {
  const { placements } = currentPlan();
  return {
    gpu: [placements.id, placements.clip].some((p) => p && p.backend !== "cpu"),
    cores: os.availableParallelism(),
    // A container's memory limit, when it has one.
    memoryBytes: Math.min(os.totalmem(), process.constrainedMemory() || Infinity),
    recentMs,
  };
}

export function matchPace(f: PaceFacts = facts()): Pace {
  const weakCpuOnly = !f.gpu && (f.cores <= FEW_CORES || f.memoryBytes <= LITTLE_MEMORY);
  return weakCpuOnly || (f.recentMs ?? 0) > SLOW_PHOTO_MS ? "slow" : "normal";
}
