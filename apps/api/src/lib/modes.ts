// Which modes (packages/shared/src/modes.ts) are on, per account and for the install. Cached for
// the process; whatever changes users.modes calls forgetModes().
import type { FastifyReply, FastifyRequest } from "fastify";
import { defaultModesFor, isViewModePath, MODES, type Mode, type VehicleKind } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";
import { appBuild } from "./appBuild.js";

const byUser = new Map<string, Mode[]>();
let installModes: Set<Mode> | null = null;

export async function userModes(userId: string): Promise<Mode[]> {
  const cached = byUser.get(userId);
  if (cached) return cached;
  const res = await pool.query<{ modes: Mode[] }>(`SELECT modes FROM users WHERE id = $1`, [userId]);
  const modes = res.rows[0]?.modes;
  // An id with no account yet isn't cached, so the account's own modes count once it exists.
  if (!modes) return [...defaultModesFor(appBuild())];
  byUser.set(userId, modes);
  return modes;
}

/** True when any account has the mode on, or, before the first account exists (the catalog seed
 * runs then), when the build's default has it. */
export async function installHasMode(mode: Mode): Promise<boolean> {
  if (!installModes) {
    const res = await pool.query<{ mode: Mode }>(`SELECT DISTINCT unnest(modes) AS mode FROM users`);
    // Not cached with no accounts yet, so the first account's modes count once it exists.
    if (res.rows.length === 0) return defaultModesFor(appBuild()).includes(mode);
    installModes = new Set(res.rows.map((r) => r.mode));
  }
  return installModes.has(mode);
}

/** Drops the cached answers, for whatever changes an account's modes. */
export function forgetModes(): void {
  byUser.clear();
  installModes = null;
}

/** The FROM source for anything the user looks at (lists, counts, covers, facets, folders).
 * Wildlife alone is exactly `captures`, so Lifer's SQL doesn't change; other sets filter
 * `library_captures` by inlined literals, safe because each is checked against MODES. Identity
 * statements (duplicates, file identity, membership writes, sync) read every mode instead. */
export function capturesFor(modes: readonly Mode[]): string {
  for (const m of modes) if (!MODES.includes(m)) throw new Error(`Unknown mode: ${String(m)}`);
  if (modes.length === 0) throw new Error("capturesFor needs at least one mode");
  // In MODES order, so the same set always gives the same SQL.
  const set = MODES.filter((m) => modes.includes(m));
  if (set.length === 1 && set[0] === "wildlife") return "captures";
  return `(SELECT * FROM library_captures WHERE domain IN (${set.map((m) => `'${m}'`).join(", ")}))`;
}

/** preValidation, once for every API route: takes `?mode=` off the query on the view's paths
 * (VIEW_MODE_PATHS), so no route's own query schema ever sees it. */
export async function viewModeHook(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const query = request.query as Record<string, unknown> | undefined;
  if (!query || !("mode" in query)) return;
  const path = request.url.split("?")[0].replace(/^\/api(?=\/)/, "");
  if (!isViewModePath(path)) return;
  const mode = query.mode;
  delete query.mode;
  if (mode === "all") return;
  if (!MODES.includes(mode as Mode)) return reply.code(400).send({ error: "That isn't a mode" });
  request.viewMode = mode as Mode;
}

/** The modes whose photos a request shows: every mode that's on, or the one its `?mode=` view
 * names. A photo in a mode that's off stays out of sight and comes back when the mode is on again. */
export async function viewModes(request: FastifyRequest): Promise<Mode[]> {
  const modes = await userModes(request.user!.id);
  const mode = request.viewMode;
  if (!mode) return modes;
  if (!modes.includes(mode)) throw Object.assign(new Error("That mode is off"), { statusCode: 400 });
  return [mode];
}

/** What an import's wildlife pass concluded about a photo. `not-wildlife` is reimport's left-out
 * shape: `sure` false means probably no wildlife. */
export type ImportOutcome = { status: "settled" } | { status: "unsure" } | { status: "not-wildlife"; sure: boolean };

/** The one place an import decides a photo's mode, so every import path agrees. Null means
 * today's path: set aside, or ask in Review. `vehicle` is what vehicleLook read, if anything. */
export async function importModeFor(
  userId: string,
  outcome: ImportOutcome,
  vehicle?: { named: boolean; kind: VehicleKind | null } | null,
): Promise<Mode | null> {
  const modes = await userModes(userId);
  // Sports is chosen, never guessed: only an account with nothing else on files there by default.
  if (modes.length === 1 && modes[0] === "sports") return "sports";
  const wildlife = modes.includes("wildlife");
  if (wildlife && outcome.status === "settled") return "wildlife";
  if (modes.includes("vehicles")) {
    if (vehicle && (vehicle.named || vehicle.kind)) return "vehicles";
    if (!wildlife && !modes.includes("general")) return "vehicles";
  }
  if (modes.includes("general") && (!wildlife || (outcome.status === "not-wildlife" && outcome.sure))) return "general";
  return null;
}
