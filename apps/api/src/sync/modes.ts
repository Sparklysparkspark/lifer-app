// The account's modes between a linked desktop and its server (sync protocol 4): the newest
// choice wins, and one never made (modes_changed_at null) loses to any.
import type { Pool, PoolClient } from "pg";
import { Type, type Static } from "typebox";
import { MODES, type Mode } from "@lifer/shared";
import { log } from "@lifer/core/lib/log.js";
import { Nullable } from "../lib/schema.js";
import { forgetModes } from "../lib/modes.js";
import { startWildlifeWork } from "../lib/wildlifeWork.js";
import { isoStamp } from "./changes.js";

type Db = Pick<Pool | PoolClient, "query">;

/** A peer below this protocol can't take the account's modes: Beaver holds its photos outside
 *  Wildlife back from it. */
export const MODES_PROTOCOL = 4;

// Strings, not MODES: a peer may know a mode this side doesn't, and that must never fail a sync.
export const SyncModesSchema = Type.Object({
  modes: Type.Array(Type.String({ maxLength: 50 }), { minItems: 1, maxItems: 20 }),
  /** When the person last chose them; null if they never did, which loses to any choice. */
  changedAt: Nullable(Type.String({ format: "date-time" })),
});
export type SyncModes = Static<typeof SyncModesSchema>;

export async function readModes(db: Db, userId: string): Promise<SyncModes> {
  const res = await db.query<SyncModes>(
    `SELECT modes, ${isoStamp("modes_changed_at")} AS "changedAt" FROM users WHERE id = $1`,
    [userId],
  );
  return res.rows[0];
}

/** Takes the other side's modes when its choice is newer, leaving out modes this side doesn't
 *  know (none known keeps its own). The winning pair either way. */
export async function takeModes(db: Db, userId: string, theirs: SyncModes): Promise<SyncModes> {
  const modes = theirs.modes.filter((m): m is Mode => MODES.includes(m as Mode));
  const res = await db.query(
    `UPDATE users SET modes = $2, modes_changed_at = $3 WHERE id = $1 AND cardinality($2::text[]) > 0
       AND $3::timestamptz > COALESCE(modes_changed_at, '-infinity')`,
    [userId, [...new Set(modes)], theirs.changedAt],
  );
  if (res.rowCount) {
    forgetModes();
    if (modes.includes("wildlife")) startWildlifeWork(log);
  }
  return readModes(db, userId);
}
