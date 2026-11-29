import { isRawVideoName } from "./photoFormats";

const stemOf = (name: string) => name.replace(/\.[^.]*$/, "").toLowerCase();
// Cameras and editors often mark a proxy's name: A001C002_Proxy.mp4, _PRX, _P, _S.
const proxyStemOf = (name: string) => stemOf(name).replace(/_(proxy|prx|p|s)$/, "");
const isPlayableClip = (name: string) => /\.(mp4|mov)$/i.test(name);

/** The files as rows, each RAW clip taking the MP4 or MOV of the same name (a proxy suffix aside)
 *  as its proxy, when exactly one has it. A proxy named otherwise pairs later, by timing
 *  (timedProxyPairs). */
export function withProxies(files: File[]): { files: File[]; proxyOf: Map<File, File> } {
  const proxyOf = new Map<File, File>();
  const playable = files.filter((f) => isPlayableClip(f.name));
  for (const raw of files.filter((f) => isRawVideoName(f.name))) {
    const matches = playable.filter((p) => proxyStemOf(p.name) === stemOf(raw.name));
    if (matches.length === 1) proxyOf.set(raw, matches[0]);
  }
  const used = new Set(proxyOf.values());
  return { files: files.filter((f) => !used.has(f)), proxyOf };
}

export interface ClipTiming {
  startedAt: string | null;
  durationSeconds: number | null;
}

interface TimedRow {
  key: string;
  file: File;
  proxy?: File;
  clip?: ClipTiming | null;
  isInspecting?: boolean;
  status: string;
}

const START_TOLERANCE_S = 2;
const LENGTH_TOLERANCE_S = 0.5;
// A RAW file can record local time where its MP4 records UTC: whole timezone steps don't count.
const TIMEZONE_STEP_S = 15 * 60;

function sameTake(a: ClipTiming, b: ClipTiming): boolean {
  if (!a.startedAt || !b.startedAt || a.durationSeconds == null || b.durationSeconds == null) return false;
  if (Math.abs(a.durationSeconds - b.durationSeconds) > LENGTH_TOLERANCE_S) return false;
  const apart = Math.abs(Date.parse(a.startedAt) - Date.parse(b.startedAt)) / 1000;
  const offStep = apart % TIMEZONE_STEP_S;
  return Math.min(offStep, TIMEZONE_STEP_S - offStep) <= START_TOLERANCE_S;
}

/** [RAW clip, proxy] row keys for checked RAW clips without a proxy and the one checked MP4 or MOV
 *  whose start (within 2 s) and length (within 0.5 s) match, when the match is unique both ways. */
export function timedProxyPairs(rows: TimedRow[]): Array<[string, string]> {
  const ready = rows.filter((r) => r.status === "ready" && !r.isInspecting && r.clip);
  const raws = ready.filter((r) => isRawVideoName(r.file.name) && !r.proxy);
  const clips = ready.filter((r) => isPlayableClip(r.file.name));
  const pairs: Array<[string, string]> = [];
  for (const raw of raws) {
    const matches = clips.filter((c) => sameTake(raw.clip!, c.clip!));
    if (matches.length !== 1) continue;
    const back = raws.filter((r) => sameTake(r.clip!, matches[0].clip!));
    if (back.length === 1) pairs.push([raw.key, matches[0].key]);
  }
  return pairs;
}
