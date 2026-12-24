// Which modes (packages/shared/src/modes.ts) are on, per account and for the install. Nothing
// changes modes yet (users.modes, migration 241), so the answers are cached for the process.
import { INSTALL_DEFAULT_MODES, type Mode } from "@lifer/shared";
import { pool } from "@lifer/core/db.js";

const byUser = new Map<string, Mode[]>();
let installModes: Set<Mode> | null = null;

export async function userModes(userId: string): Promise<Mode[]> {
  const cached = byUser.get(userId);
  if (cached) return cached;
  const res = await pool.query<{ modes: Mode[] }>(`SELECT modes FROM users WHERE id = $1`, [userId]);
  const modes = res.rows[0]?.modes;
  // An id with no account yet isn't cached, so the account's own modes count once it exists.
  if (!modes) return [...INSTALL_DEFAULT_MODES];
  byUser.set(userId, modes);
  return modes;
}

/** True when any account has the mode on, or, before the first account exists (the catalog seed
 * runs then), when the build's default has it. */
export async function installHasMode(mode: Mode): Promise<boolean> {
  if (!installModes) {
    const res = await pool.query<{ mode: Mode }>(`SELECT DISTINCT unnest(modes) AS mode FROM users`);
    // Not cached with no accounts yet, so the first account's modes count once it exists.
    if (res.rows.length === 0) return INSTALL_DEFAULT_MODES.includes(mode);
    installModes = new Set(res.rows.map((r) => r.mode));
  }
  return installModes.has(mode);
}

/** Drops the cached answers, for whatever changes an account's modes. */
export function forgetModes(): void {
  byUser.clear();
  installModes = null;
}
