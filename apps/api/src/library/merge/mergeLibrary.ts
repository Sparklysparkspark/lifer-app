// Merges another library's database into this one (MOD-4b): a Beaver's own photos into the Lifer
// library it just took over. The source is a second database the shell started from the set-aside
// copy, opened read-only, so it is never changed. Originals are never copied or moved: merged
// photos point at the same files. Photos in both are kept once (mergeCaptures.ts); every other
// table is copied with its ids (copyTables.ts, the list in mergePlan.ts). The job resumes from
// install_settings.library_merge and a rerun adds nothing. Every decision lands in
// library_merge_log, which the summary, the review list and Undo read.
import type { FastifyInstance } from "fastify";
import pg, { type Pool, type PoolClient } from "pg";
import { Type } from "typebox";
import { APP_DATA_DIR } from "@lifer/core/config.js";
import { pool, withTransaction } from "@lifer/core/db.js";
import { log } from "@lifer/core/lib/log.js";
import { requireAuth } from "../../auth/session.js";
import { requireShell } from "../../plugins/routes.js";
import { createJob, type JobContext } from "../../lib/job.js";
import { getInstallSetting, setInstallSetting } from "../../lib/installSettings.js";
import { jobStatusFields, Nullable, Ok, replies, withSchemas } from "../../lib/schema.js";
import { SecretBox, secretBox } from "../../lib/secretBox.js";
import { asSyncApply, listUserSpecies, type PushedUserSpecies } from "../../sync/changes.js";
import { applyPushedUserSpecies } from "../../sync/pushServer.js";
import {
  carryRow,
  copyOrder,
  fillDeferred,
  insertRows,
  keyJson,
  matchExisting,
  q,
  readPage,
  readSchema,
  recordLeftOut,
  type CopyContext,
  type Fk,
  type TableMeta,
} from "./copyTables.js";
import { findMatches, settleMatched } from "./mergeCaptures.js";
import { COPIED, unplannedTables } from "./mergePlan.js";

type Row = Record<string, unknown>;

const STATE_KEY = "library_merge";
const BATCH = 500;
const PAIR_BATCH = 200;

export interface MergeState {
  /** The source library's instance id: one merge per source. */
  mergeId: string;
  /** Tables finished; "captures_all:matched" is the photos-in-both step. */
  done: string[];
  table: string | null;
  after: unknown[] | null;
  /** Apps paired only to the source, to connect again here. */
  reconnect: string[];
  /** Modes and filing rules the merge added to the person here, once added; Undo takes them back. */
  modes?: { user: string; added: string[]; rules: string[] };
  /** The server the source library was linked to, if any. */
  sourceServer?: string | null;
  finishedAt: string | null;
  undoneAt: string | null;
}

export interface MergeSummary {
  added: number;
  alreadyThere: number;
  keptBoth: { kind: "album" | "trip"; name: string }[];
  reconnect: string[];
  /** Rows that couldn't come over (they pointed at something the source lacked, or this library has its own). */
  dropped: number;
  /** Rows left out because a secret in them couldn't be read (an iNaturalist link to make again). */
  secretsDropped: number;
  finishedAt: string | null;
  undoneAt: string | null;
}

export interface MergeOptions {
  source: Pick<Pool, "query" | "connect">;
  target: Pool;
  targetUser: string;
  sourceAppData: string;
  sourceBox: SecretBox;
  targetAppData?: string;
  targetBox?: SecretBox;
}

/** Thrown for a reason the person can act on; the job shows its message as is. */
class MergeRefused extends Error {}

const one = async <T>(db: Pick<Pool, "query">, sql: string, args: unknown[] = []) =>
  (await db.query(sql, args)).rows[0] as T | undefined;

const keyOf = (meta: TableMeta, row: Row) => meta.pk.map((c) => row[c]);
const selfRef = (meta: TableMeta) => meta.fks.find((fk) => fk.refTable === meta.name && fk.columns.length === 1);

export async function runMerge(
  opts: MergeOptions,
  ctx: Pick<JobContext<MergeSummary>, "update" | "throwIfCancelled"> = { update: () => {}, throwIfCancelled: () => {} },
): Promise<MergeSummary> {
  const { source, target, targetUser } = opts;
  const migrations = async (db: Pick<Pool, "query">) =>
    (await db.query<{ f: string }>(`SELECT filename AS f FROM schema_migrations ORDER BY 1`)).rows
      .map((r) => r.f)
      .join();
  if ((await migrations(source)) !== (await migrations(target)))
    throw new MergeRefused(
      "The two libraries are on different versions. Open the other app once to update it, then try again.",
    );
  const instance = (db: Pick<Pool, "query">) =>
    one<{ id: string }>(db, `SELECT value #>> '{}' AS id FROM install_settings WHERE key = 'instance_id'`);
  const mergeId = (await instance(source))?.id;
  if (!mergeId) throw new MergeRefused("That library can't be read. Try again.");
  if (mergeId === (await instance(target))?.id) throw new MergeRefused("That library is this one: it's already here.");
  const users = (await source.query<{ id: string }>(`SELECT id FROM users`)).rows;
  if (users.length !== 1) throw new MergeRefused("Only a library with one person in it can be merged.");
  const sourceUser = users[0].id;
  const schema = await readSchema(target);
  const unplanned = unplannedTables([...schema.keys()]);
  if (unplanned.length > 0) {
    log.error({ unplanned }, "[library-merge] tables neither copied nor skipped");
    throw new MergeRefused("This version can't merge libraries yet. Update the app and try again.");
  }
  const { order, deferred } = copyOrder(
    schema,
    Object.keys(COPIED).filter((t) => schema.has(t)),
  );

  let state = await getInstallSetting<MergeState>(target, STATE_KEY);
  if (state?.mergeId !== mergeId) {
    state = { mergeId, done: [], table: null, after: null, reconnect: [], finishedAt: null, undoneAt: null };
  }
  if (state.undoneAt) throw new MergeRefused("This merge was undone. Bring the library over again to merge it.");
  state.reconnect = await reconnectList(source, target);
  state.sourceServer = await linkedServer(source);

  const client = await target.connect();
  const copy: CopyContext = {
    target: client,
    mergeId,
    schema,
    maps: new Map([["users", new Map([[sourceUser, targetUser]])]]),
    sourceAppData: opts.sourceAppData,
    targetAppData: opts.targetAppData ?? APP_DATA_DIR,
    sourceBox: opts.sourceBox,
    targetBox: opts.targetBox ?? secretBox,
  };
  const save = (db: PoolClient) => setInstallSetting(db, STATE_KEY, state);
  const inTx = async <T>(fn: () => Promise<T>): Promise<T> => {
    await client.query("BEGIN");
    try {
      const out = await fn();
      await save(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    }
  };
  try {
    if (!state.modes) await inTx(() => addModes(source, client, sourceUser, targetUser, state));
    let matched = new Map<string, string>();
    for (const [i, table] of order.entries()) {
      ctx.throwIfCancelled();
      ctx.update({ phase: "merging", processed: i, total: order.length, currentItem: table });
      const meta = schema.get(table)!;
      const plan = COPIED[table];
      if (table === "captures_all") {
        const found = await findMatches(source, client, sourceUser, targetUser, mergeId);
        matched = found.matched;
        copy.maps.set("captures_all", matched);
        copy.maps.set("photos", found.photos);
        await settleAll(source, client, sourceUser, targetUser, state, matched, inTx, ctx);
      }
      // Matching tables run whole every time: their maps feed the tables after them.
      if (state.done.includes(table) && !plan.match) {
        // Nothing to copy.
      } else if (table === "user_species") {
        await inTx(() => mergeMarks(source, client, sourceUser, targetUser, mergeId, copy.maps.get("photos")!));
      } else {
        const skip =
          table === "captures_all"
            ? (r: Row) => matched.has(r.id as string)
            : table === "photos"
              ? (r: Row) => matched.has(r.capture_id as string)
              : () => false;
        await copyTable(source, copy, meta, state, deferred.get(table) ?? [], skip, inTx, ctx);
      }
      if (!state.done.includes(table)) {
        state.done.push(table);
        state.table = null;
        state.after = null;
        await inTx(async () => {});
      }
      // References left empty to break a cycle, now that what they point at is here.
      for (const [owner, fks] of deferred) {
        const due = fks.filter((fk) => fk.refTable === table);
        if (due.length > 0 && state.done.includes(owner)) await fillTable(source, copy, schema.get(owner)!, due);
      }
    }
    await inTx(async () => {
      await recordKeptBoth(client, mergeId);
      // The database's clock, since undo compares it with rows' updated_at, after every merge write.
      state.finishedAt ??= (
        await client.query<{ at: string }>(`SELECT to_json(clock_timestamp()) #>> '{}' AS at`)
      ).rows[0].at;
    });
  } finally {
    client.release();
  }
  return (await mergeSummary(target))!;
}

// The source's modes join these, and its filing rule for a mode this library has none for.
async function addModes(
  source: Pick<Pool, "query">,
  target: PoolClient,
  sourceUser: string,
  targetUser: string,
  state: MergeState,
): Promise<void> {
  const q1 = `SELECT modes, mode_filing_rules AS rules FROM users WHERE id = $1`;
  const theirs = await one<{ modes: string[]; rules: Record<string, unknown> }>(source, q1, [sourceUser]);
  const ours = await one<{ modes: string[]; rules: Record<string, unknown> }>(target, q1, [targetUser]);
  const added = (theirs?.modes ?? []).filter((m) => !ours?.modes.includes(m));
  const rules = Object.keys(theirs?.rules ?? {}).filter((k) => !(k in (ours?.rules ?? {})));
  await target.query(
    `UPDATE users SET modes = modes || $2::text[],
       modes_changed_at = CASE WHEN cardinality($2::text[]) > 0 THEN now() ELSE modes_changed_at END,
       mode_filing_rules = $3::jsonb || mode_filing_rules
     WHERE id = $1`,
    [targetUser, added, theirs?.rules ?? {}],
  );
  state.modes = { user: targetUser, added, rules };
}

async function settleAll(
  source: Pick<Pool, "query">,
  client: PoolClient,
  sourceUser: string,
  targetUser: string,
  state: MergeState,
  matched: Map<string, string>,
  inTx: <T>(fn: () => Promise<T>) => Promise<T>,
  ctx: Pick<JobContext<MergeSummary>, "throwIfCancelled">,
): Promise<void> {
  const step = "captures_all:matched";
  if (state.done.includes(step)) return;
  const after = state.table === step ? String(state.after?.[0]) : "";
  const pairs = [...matched].filter(([s]) => s > after).sort(([a], [b]) => (a < b ? -1 : 1));
  for (let i = 0; i < pairs.length; i += PAIR_BATCH) {
    ctx.throwIfCancelled();
    const batch = pairs.slice(i, i + PAIR_BATCH);
    await inTx(async () => {
      await settleMatched(source, client, sourceUser, targetUser, state.mergeId, batch);
      state.table = step;
      state.after = [batch.at(-1)![0]];
    });
  }
  state.done.push(step);
  state.table = null;
  state.after = null;
  await inTx(async () => {});
}

async function copyTable(
  source: Pick<Pool, "query">,
  copy: CopyContext,
  meta: TableMeta,
  state: MergeState,
  deferred: Fk[],
  skip: (r: Row) => boolean,
  inTx: <T>(fn: () => Promise<T>) => Promise<T>,
  ctx: Pick<JobContext<MergeSummary>, "throwIfCancelled">,
): Promise<void> {
  const plan = COPIED[meta.name];
  const where = plan.referencedOnly ? referencedBy(copy.schema, meta) : "true";
  const onOld = plan.newOnly ? meta.fks.find((fk) => fk.refTable === plan.newOnly && fk.columns.length === 1) : null;
  const write = async (rows: Row[]) => {
    const carried: Row[] = [];
    const unreadable: Row[] = [];
    const queuedOnOld: Row[] = [];
    for (const r of rows) {
      if (skip(r)) continue;
      if (onOld && copy.maps.get(onOld.refTable)?.has(r[onOld.columns[0]] as string)) {
        queuedOnOld.push(r);
        continue;
      }
      const c = carryRow(copy, meta, r, plan);
      if (c) carried.push(c);
      else unreadable.push(r);
    }
    await recordLeftOut(copy, meta, unreadable);
    await recordLeftOut(copy, meta, queuedOnOld, "dropped", { reason: "queued on a copy already here" });
    const ours = plan.onePerPerson ? await ownRows(copy, meta, carried) : new Set<string>();
    const theirs = carried.filter((r) => ours.has(String(r.user_id)));
    await recordLeftOut(copy, meta, theirs, "dropped", { reason: "this library has its own", app: plan.onePerPerson! });
    const rest = carried.filter((r) => !ours.has(String(r.user_id)));
    await insertRows(copy, meta, plan, await matchExisting(copy, meta, plan, rest), deferred);
  };
  const self = selfRef(meta);
  if (self) {
    // Parents first, so a child's parent is mapped before it is matched (a car model under its make).
    const rows: Row[] = [];
    for (let after: unknown[] | null = null; ;) {
      const page = await readPage(source, meta, after, BATCH * 10, where);
      rows.push(...page);
      if (page.length < BATCH * 10) break;
      after = keyOf(meta, page.at(-1)!);
    }
    const seen = new Set<string>();
    let left = rows;
    while (left.length > 0) {
      const map = copy.maps.get(meta.name);
      const ready = left.filter((r) => {
        const parent = r[self.columns[0]] as string | null;
        return !parent || seen.has(parent) || !!map?.has(parent);
      });
      // Whatever never gets ready (a parent the source lacks) goes last, its reference cleared.
      const pass = ready.length > 0 ? ready : left;
      await inTx(() => write(pass));
      for (const r of pass) seen.add(String(r[meta.pk[0]]));
      left = left.filter((r) => !pass.includes(r));
    }
    return;
  }
  let after = state.table === meta.name ? state.after : null;
  for (;;) {
    ctx.throwIfCancelled();
    const page = await readPage(source, meta, after, BATCH, where);
    if (page.length === 0) break;
    after = meta.pk.length > 0 ? keyOf(meta, page.at(-1)!) : null;
    await inTx(async () => {
      await write(page);
      state.table = meta.name;
      state.after = after;
    });
    if (page.length < BATCH || !after) break;
  }
}

// The people here who have their own row of a one-per-person table (not one this merge added).
async function ownRows(copy: CopyContext, meta: TableMeta, rows: Row[]): Promise<Set<string>> {
  if (rows.length === 0) return new Set();
  const res = await copy.target.query<{ u: string }>(
    `SELECT t.user_id AS u FROM ${q(meta.name)} t WHERE t.user_id = ANY($1::uuid[])
       AND NOT EXISTS (SELECT 1 FROM library_merge_log l WHERE l.merge_id = $2 AND l.table_name = $3
                       AND l.action = 'added' AND l.row_key = ${keyJson(meta.pk, "t")})`,
    [rows.map((r) => r.user_id), copy.mergeId, meta.name],
  );
  return new Set(res.rows.map((r) => r.u));
}

// Rows of the table that copied tables point at, plus a person's own entries (custom species).
function referencedBy(schema: Map<string, TableMeta>, meta: TableMeta): string {
  const refs = [...schema.values()].flatMap((t) =>
    t.name in COPIED && t.name !== meta.name
      ? t.fks
          .filter((fk) => fk.refTable === meta.name && fk.columns.length === 1)
          .map((fk) => `SELECT ${q(fk.columns[0])} FROM ${q(t.name)}`)
      : [],
  );
  const owned = meta.columns.some((c) => c.name === "owner_user_id") ? " OR t.owner_user_id IS NOT NULL" : "";
  return refs.length > 0 ? `(t.${q(meta.pk[0])} IN (${refs.join(" UNION ")})${owned})` : "false";
}

async function fillTable(source: Pick<Pool, "query">, copy: CopyContext, meta: TableMeta, fks: Fk[]): Promise<void> {
  const where = fks.map((fk) => `t.${q(fk.columns[0])} IS NOT NULL`).join(" OR ");
  for (let after: unknown[] | null = null; ;) {
    const page = await readPage(source, meta, after, BATCH, where);
    if (page.length === 0) break;
    const carried = page.map((r) => carryRow(copy, meta, r, COPIED[meta.name])).filter((r): r is Row => r !== null);
    await fillDeferred(copy, meta, fks, carried);
    if (page.length < BATCH) break;
    after = keyOf(meta, page.at(-1)!);
  }
}

// Species marks by name, newest wins; a photographed species is never marked back to only seen.
async function mergeMarks(
  source: Pick<Pool, "query">,
  target: PoolClient,
  sourceUser: string,
  targetUser: string,
  mergeId: string,
  photos: Map<string, string>,
): Promise<void> {
  const theirs = await listUserSpecies(source, sourceUser);
  if (theirs.length === 0) return;
  const ours = new Map((await listUserSpecies(target, targetUser)).map((m) => [m.scientificName, m]));
  const rows: PushedUserSpecies[] = theirs.map((s) => {
    const t = ours.get(s.scientificName);
    const row: PushedUserSpecies = {
      ...s,
      coverPhotoId: s.coverPhotoId ? (photos.get(s.coverPhotoId) ?? s.coverPhotoId) : null,
      baseUpdatedAt: s.updatedAt ?? null,
    };
    if (t?.state === "collected" && s.state !== "collected") {
      row.state = "collected";
      row.firstCollected = t.firstCollected;
    } else if (
      t?.state === "collected" &&
      t.firstCollected &&
      s.firstCollected &&
      t.firstCollected < s.firstCollected
    ) {
      row.firstCollected = t.firstCollected;
    }
    return row;
  });
  const before = await target.query<{ name: string; row: unknown; species_id: string }>(
    `SELECT s.scientific_name AS name, us.species_id, to_jsonb(us) AS row FROM user_species us
     JOIN species s ON s.id = us.species_id WHERE us.user_id = $1 AND s.scientific_name = ANY($2)`,
    [targetUser, rows.map((r) => r.scientificName)],
  );
  const had = new Map(before.rows.map((r) => [r.name, r]));
  const { stamps } = await applyPushedUserSpecies(target, targetUser, rows);
  for (const name of Object.keys(stamps)) {
    const prior = had.get(name);
    await target.query(
      `INSERT INTO library_merge_log (merge_id, table_name, action, row_key, before)
       SELECT $1, 'user_species', $2, jsonb_build_object('user_id', $3::uuid, 'species_id', s.id), $4
       FROM species s WHERE s.id = COALESCE($5::uuid, (SELECT id FROM species WHERE scientific_name = $6 ORDER BY id LIMIT 1))
       ON CONFLICT DO NOTHING`,
      [mergeId, prior ? "updated" : "added", targetUser, prior?.row ?? null, prior?.species_id ?? null, name],
    );
  }
}

// Same-named albums and trips are both kept, and listed so the person can merge them.
async function recordKeptBoth(db: PoolClient, mergeId: string): Promise<void> {
  for (const table of ["albums", "trips"]) {
    await db.query(
      `INSERT INTO library_merge_log (merge_id, table_name, action, row_key, detail)
       SELECT $1, $2, 'kept-both', l.row_key, jsonb_build_object('name', x.name)
       FROM library_merge_log l JOIN ${q(table)} x ON x.id = (l.row_key->>'id')::uuid
       WHERE l.merge_id = $1 AND l.table_name = $2 AND l.action = 'added'
         AND EXISTS (SELECT 1 FROM ${q(table)} o WHERE o.user_id = x.user_id AND o.id <> x.id AND lower(o.name) = lower(x.name)
           AND NOT EXISTS (SELECT 1 FROM library_merge_log a WHERE a.merge_id = $1 AND a.table_name = $2
                           AND a.action = 'added' AND a.row_key = jsonb_build_object('id', o.id)))
       ON CONFLICT DO NOTHING`,
      [mergeId, table],
    );
  }
}

const linkedServer = async (db: Pick<Pool, "query">) =>
  (await one<{ id: string }>(db, `SELECT value #>> '{}' AS id FROM install_settings WHERE key = 'sync_instance'`))
    ?.id ?? null;

// Rows whose sync key is shared rather than an id the merge brought (a species name, a term, a
// photo here): the server may have had one before the merge, so Undo never sends their deletion.
const SHARED_KEY = new Set(["user_species", "smart_tag_hidden_terms", "species_split_kept"]);

// Apps paired only to the source: their keys stay behind, so they connect again here.
async function reconnectList(source: Pick<Pool, "query">, target: Pick<Pool, "query">): Promise<string[]> {
  const ours = new Set((await target.query<{ h: string }>(`SELECT key_hash AS h FROM api_keys`)).rows.map((r) => r.h));
  const theirs = await source.query<{ name: string; h: string }>(
    `SELECT name, key_hash AS h FROM api_keys ORDER BY name`,
  );
  return [...new Set(theirs.rows.filter((r) => !ours.has(r.h)).map((r) => r.name))];
}

export async function mergeSummary(db: Pick<Pool, "query">): Promise<MergeSummary | null> {
  const state = await getInstallSetting<MergeState>(db as Pool, STATE_KEY);
  if (!state) return null;
  const counts = await db.query<{ table_name: string; action: string; n: number }>(
    `SELECT table_name, action, count(*)::int AS n FROM library_merge_log WHERE merge_id = $1 GROUP BY 1, 2`,
    [state.mergeId],
  );
  const n = (table: string | null, action: string) =>
    counts.rows
      .filter((r) => (table === null || r.table_name === table) && r.action === action)
      .reduce((a, r) => a + r.n, 0);
  const kept = await db.query<{ table_name: string; name: string }>(
    `SELECT table_name, detail->>'name' AS name FROM library_merge_log
     WHERE merge_id = $1 AND action = 'kept-both' ORDER BY table_name, lower(detail->>'name')`,
    [state.mergeId],
  );
  const secretsDropped = n(null, "secret-dropped");
  const leftOut = await db.query<{ app: string }>(
    `SELECT DISTINCT detail->>'app' AS app FROM library_merge_log
     WHERE merge_id = $1 AND action = 'dropped' AND detail ? 'app' ORDER BY 1`,
    [state.mergeId],
  );
  const reconnect = [
    ...state.reconnect,
    ...leftOut.rows.map((r) => r.app),
    ...(secretsDropped > 0 ? ["iNaturalist"] : []),
  ];
  return {
    added: n("captures_all", "added"),
    alreadyThere: n("captures_all", "matched"),
    keptBoth: kept.rows.map((r) => ({ kind: r.table_name === "albums" ? "album" : "trip", name: r.name })),
    reconnect: [...new Set(reconnect)],
    dropped: n(null, "dropped"),
    secretsDropped,
    finishedAt: state.finishedAt,
    undoneAt: state.undoneAt,
  };
}

/** Reverses a finished merge: rows changed go back to how they were, rows added are removed.
 *  A row changed again since the merge finished stays as it is now, and is counted. On a library
 *  linked to a server, rows put back keep their sync bookkeeping and are stamped now, so the next
 *  push sends them over the merged versions; a removed row this library sent since the merge is
 *  deleted there too, unless the server may have had it before (then it stays there). */
export async function undoMerge(db: Pool): Promise<{ restored: number; removed: number; keptChanged: number }> {
  return withTransaction(
    async (client) => {
      const state = await getInstallSetting<MergeState>(client, STATE_KEY);
      if (!state?.finishedAt) throw new MergeRefused("There's no finished merge to undo.");
      if (state.undoneAt) throw new MergeRefused("This merge was already undone.");
      const schema = await readSchema(client);
      const { order } = copyOrder(
        schema,
        Object.keys(COPIED).filter((t) => schema.has(t)),
      );
      // Deletions are recorded only for the rows chosen below.
      await asSyncApply(client);
      const sameServer = !!state.sourceServer && state.sourceServer === (await linkedServer(client));
      let restored = 0;
      let keptChanged = 0;
      for (const table of ["captures_all", "user_species"]) {
        const meta = schema.get(table)!;
        // The server's version stays the base, and updated_at is stamped now (the trigger).
        const cols = meta.columns
          .map((c) => c.name)
          .filter((c) => !["pushed_at", "remote_id", "remote_updated_at", "updated_at"].includes(c))
          .map(q);
        const logged = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM library_merge_log WHERE merge_id = $1 AND table_name = $2 AND action = 'updated'`,
          [state.mergeId, table],
        );
        const res = await client.query(
          `UPDATE ${q(table)} t SET (${cols.join(", ")}) =
             (SELECT ${cols.map((c) => `b.${c}`).join(", ")} FROM jsonb_populate_record(NULL::${q(table)}, l.before) b)
           FROM library_merge_log l
           WHERE l.merge_id = $1 AND l.table_name = $2 AND l.action = 'updated' AND l.before IS NOT NULL
             AND ${meta.pk.map((c) => `t.${q(c)} = (l.row_key->>'${c}')::uuid`).join(" AND ")}
             AND t.updated_at <= $3::timestamptz`,
          [state.mergeId, table, state.finishedAt],
        );
        restored += res.rowCount ?? 0;
        keptChanged += logged.rows[0].n - (res.rowCount ?? 0);
      }
      // What stays of the rows added: one edited since, one something not from the merge (or
      // staying) points at, and a staying row's own rows that point at nothing else going (a kept
      // photo's versions, a kept album's photos here). A row's derived data never holds it.
      await client.query(
        `CREATE TEMP TABLE merge_undo ON COMMIT DROP AS SELECT DISTINCT table_name AS t, row_key AS k, false AS kept, false AS sent
         FROM library_merge_log WHERE merge_id = $1 AND action = 'added'`,
        [state.mergeId],
      );
      await client.query(`CREATE INDEX ON merge_undo (t, k)`);
      const added = new Set(
        (await client.query<{ t: string }>(`SELECT DISTINCT t FROM merge_undo`)).rows.map((r) => r.t),
      );
      const tables = order.filter((t) => added.has(t));
      const keyCols = (meta: TableMeta) => (meta.pk.length > 0 ? meta.pk : meta.columns.map((c) => c.name));
      const lit = (name: string) => `'${name.replace(/'/g, "''")}'`;
      const undoRow = (table: string, alias: string, kept: string) =>
        `EXISTS (SELECT 1 FROM merge_undo v WHERE v.t = ${lit(table)} AND v.k = ${keyJson(keyCols(schema.get(table)!), alias)} AND ${kept})`;
      const on = (fk: Fk, child: string, parent: string) =>
        fk.columns.map((c, i) => `${child}.${q(c)} = ${parent}.${q(fk.refColumns[i])}`).join(" AND ");
      const holds = (child: TableMeta, fk: Fk) =>
        fk.onDelete !== "c" ||
        child.fks.some((o) => o.refTable !== fk.refTable && o.refTable in COPIED && !COPIED[o.refTable].referencedOnly);
      const mark = (table: string, cond: string, args: unknown[] = [], flag = "kept") =>
        client.query(
          `UPDATE merge_undo u SET ${flag} = true FROM ${q(table)} x
           WHERE u.t = ${lit(table)} AND NOT u.kept AND u.k = ${keyJson(keyCols(schema.get(table)!), "x")} AND (${cond})`,
          args,
        );
      for (const table of tables)
        if (schema.get(table)!.columns.some((c) => c.name === "updated_at"))
          await mark(table, `x.updated_at > $1::timestamptz`, [state.finishedAt]);
      for (let changed = true; changed;) {
        changed = false;
        for (const table of tables) {
          const meta = schema.get(table)!;
          const conds = [...schema.values()].flatMap((child) =>
            child.fks
              .filter((fk) => fk.refTable === table && holds(child, fk))
              .map((fk) => {
                const self =
                  child.name === table
                    ? ` AND (${keyCols(meta)
                        .map((c) => `c.${q(c)} IS DISTINCT FROM x.${q(c)}`)
                        .join(" OR ")})`
                    : "";
                const going = added.has(child.name) ? ` AND NOT ${undoRow(child.name, "c", "NOT v.kept")}` : "";
                return `EXISTS (SELECT 1 FROM ${q(child.name)} c WHERE ${on(fk, "c", "x")}${self}${going})`;
              }),
          );
          const parents = meta.fks.filter((fk) => added.has(fk.refTable) && fk.refTable !== table);
          const parent = (fk: Fk, kept: string) =>
            `EXISTS (SELECT 1 FROM ${q(fk.refTable)} p WHERE ${on(fk, "x", "p")} AND ${undoRow(fk.refTable, "p", kept)})`;
          const owners = parents.filter((fk) => fk.onDelete === "c");
          if (owners.length > 0)
            conds.push(
              `(${owners.map((fk) => parent(fk, "v.kept")).join(" OR ")}) AND NOT (${parents.map((fk) => parent(fk, "NOT v.kept")).join(" OR ")})`,
            );
          if (conds.length > 0 && ((await mark(table, conds.join(" OR "))).rowCount ?? 0) > 0) changed = true;
        }
      }
      // Sent since the merge (it wrote pushed_at empty). A photo only when an upload of it made a
      // new one there; any other row only when the source wasn't on this server, so its id is new there.
      for (const table of tables) {
        const meta = schema.get(table)!;
        if (SHARED_KEY.has(table) || !meta.columns.some((c) => c.name === "pushed_at")) continue;
        if (table === "captures_all")
          await mark(
            table,
            `x.pushed_at IS NOT NULL AND x.remote_id IS DISTINCT FROM x.id AND x.remote_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM library_merge_log l WHERE l.table_name = 'captures_all' AND l.action = 'added'
                             AND l.row_key = u.k AND l.detail ? 'onServer')`,
            [],
            "sent",
          );
        else if (!sameServer) await mark(table, `x.pushed_at IS NOT NULL`, [], "sent");
      }
      // Children before parents, again until nothing more goes, so a row another going row still
      // points at (no cascade) goes on a later pass.
      let removed = 0;
      for (let pass = -1; pass !== 0;) {
        pass = 0;
        for (const table of [...tables].reverse()) {
          const meta = schema.get(table)!;
          const blocked = [...schema.values()].flatMap((child) =>
            child.fks
              .filter((fk) => fk.refTable === table && (fk.onDelete === "a" || fk.onDelete === "r"))
              .map(
                (fk) =>
                  ` AND NOT EXISTS (SELECT 1 FROM ${q(child.name)} c WHERE ${on(fk, "c", "t")}${
                    child.name === table
                      ? ` AND (${keyCols(meta)
                          .map((c) => `c.${q(c)} IS DISTINCT FROM t.${q(c)}`)
                          .join(" OR ")})`
                      : ""
                  })`,
              ),
          );
          for (const sent of [false, true]) {
            // The delete triggers record a deletion to send unless lifer.sync_apply is on.
            await client.query(`SELECT set_config('lifer.sync_apply', $1, true)`, [sent ? "off" : "on"]);
            const res = await client.query(
              `DELETE FROM ${q(table)} t USING merge_undo u
               WHERE u.t = ${lit(table)} AND NOT u.kept AND u.sent = ${sent} AND u.k = ${keyJson(keyCols(meta), "t")}${blocked.join("")}`,
            );
            pass += res.rowCount ?? 0;
          }
        }
        removed += pass;
      }
      await asSyncApply(client);
      // A mode the merge added goes again unless the person chose modes since or has photos in it.
      if (state.modes?.added.length)
        await client.query(
          `WITH gone AS (SELECT ARRAY(SELECT m FROM unnest($2::text[]) m
                           WHERE NOT EXISTS (SELECT 1 FROM captures_all c WHERE c.user_id = $1 AND c.domain = m)) AS m)
           UPDATE users u SET modes = ARRAY(SELECT x FROM unnest(u.modes) x WHERE x <> ALL(gone.m)),
             mode_filing_rules = u.mode_filing_rules - ARRAY(SELECT r FROM unnest($3::text[]) r WHERE r = ANY(gone.m))
           FROM gone WHERE u.id = $1 AND u.modes_changed_at <= $4::timestamptz`,
          [state.modes.user, state.modes.added, state.modes.rules, state.finishedAt],
        );
      state.undoneAt = new Date().toISOString();
      await setInstallSetting(client, STATE_KEY, state);
      return { restored, removed, keptChanged };
    },
    {},
    db,
  );
}

// ---- Routes ----------------------------------------------------------------------------------

const mergeJob = createJob<MergeSummary | null>("library-merge");

const SummarySchema = Type.Object({
  added: Type.Integer(),
  alreadyThere: Type.Integer(),
  keptBoth: Type.Array(
    Type.Object({ kind: Type.Union([Type.Literal("album"), Type.Literal("trip")]), name: Type.String() }),
  ),
  reconnect: Type.Array(Type.String()),
  dropped: Type.Integer(),
  secretsDropped: Type.Integer(),
  finishedAt: Nullable(Type.String()),
  undoneAt: Nullable(Type.String()),
});
const StatusSchema = Type.Object({
  ...jobStatusFields(Nullable(SummarySchema)),
  summary: Nullable(SummarySchema),
});
const DecisionSchema = Type.Object({
  id: Type.Integer(),
  table: Type.String(),
  action: Type.String(),
  rowKey: Nullable(Type.Unknown()),
  sourceKey: Nullable(Type.Unknown()),
  detail: Nullable(Type.Unknown()),
  // A photo row's photo as it is now, for the review list; null once it's gone.
  photo: Nullable(
    Type.Object({ id: Nullable(Type.String()), file: Nullable(Type.String()), takenAt: Nullable(Type.String()) }),
  ),
});

// Only a database the shell started on this computer. No query string: pg lets ?host= and
// ?options= override the host and the read-only setting.
export function localDatabaseUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return /^postgres(ql)?:$/.test(u.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) && !u.search;
  } catch {
    return false;
  }
}

export async function libraryMergeRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.post(
    "/library/merge",
    {
      preValidation: [requireAuth, requireShell],
      schema: {
        body: Type.Object({
          sourceUrl: Type.String({ minLength: 1, maxLength: 2000 }),
          sourceSecretsDir: Type.String({ minLength: 1, maxLength: 4000 }),
          sourceAppData: Type.String({ minLength: 1, maxLength: 4000 }),
        }),
        response: replies(Ok, 202),
      },
    },
    async (request, reply) => {
      const { sourceUrl, sourceSecretsDir, sourceAppData } = request.body;
      if (!localDatabaseUrl(sourceUrl))
        return reply.code(400).send({ error: "The source must be a database on this computer." });
      const userId = request.user!.id;
      const started = mergeJob.start(async (ctx) => {
        // Read-only for every transaction: the set-aside library is never written.
        const source = new pg.Pool({
          connectionString: sourceUrl,
          max: 2,
          options: "-c default_transaction_read_only=on",
        });
        try {
          return await runMerge(
            { source, target: pool, targetUser: userId, sourceAppData, sourceBox: new SecretBox(sourceSecretsDir) },
            ctx,
          );
        } finally {
          await source.end();
        }
      });
      if (!started) return reply.code(409).send({ error: "A merge is already running." });
      return reply.code(202).send({ ok: true });
    },
  );

  app.get("/library/merge", { preValidation: requireAuth, schema: { response: replies(StatusSchema) } }, async () => ({
    ...mergeJob.status,
    summary: await mergeSummary(pool),
  }));

  app.get(
    "/library/merge/decisions",
    {
      preValidation: requireAuth,
      schema: {
        querystring: Type.Object({
          // One action, or several joined by commas.
          action: Type.Optional(Type.String({ maxLength: 40 })),
          table: Type.Optional(Type.String({ maxLength: 63 })),
          after: Type.Optional(Type.Integer({ minimum: 0 })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
        }),
        response: replies(Type.Object({ items: Type.Array(DecisionSchema) })),
      },
    },
    async (request) => {
      const { action, table, after = 0, limit = 100 } = request.query;
      const state = await getInstallSetting<MergeState>(pool, STATE_KEY);
      if (!state) return { items: [] };
      const res = await pool.query(
        `SELECT l.id::int, l.table_name AS table, l.action, l.row_key AS "rowKey", l.source_key AS "sourceKey", l.detail,
                (SELECT json_build_object('id', c.current_photo_id, 'takenAt', c.taken_at,
                          'file', (SELECT o.ref FROM originals o WHERE o.capture_id = c.id ORDER BY o.id LIMIT 1))
                   FROM captures_all c
                  WHERE c.id = CASE WHEN l.table_name = 'captures_all' THEN (l.row_key->>'id')::uuid END) AS photo
         FROM library_merge_log l
         WHERE l.merge_id = $1 AND l.id > $2 AND ($3::text[] IS NULL OR l.action = ANY($3))
           AND ($4::text IS NULL OR l.table_name = $4)
         ORDER BY l.id LIMIT $5`,
        [state.mergeId, after, action ? action.split(",") : null, table ?? null, limit],
      );
      return { items: res.rows };
    },
  );

  app.post(
    "/library/merge/cancel",
    { preValidation: requireAuth, schema: { response: replies(Ok) } },
    async (_request, reply) =>
      mergeJob.cancel() ? { ok: true } : reply.code(409).send({ error: "No merge is running." }),
  );

  app.post(
    "/library/merge/undo",
    { preValidation: requireAuth, schema: { response: replies(Ok, 202) } },
    async (_request, reply) => {
      const started = mergeJob.start(async (ctx) => {
        ctx.update({ phase: "undoing" });
        await undoMerge(pool);
        return mergeSummary(pool);
      });
      if (!started) return reply.code(409).send({ error: "A merge is already running." });
      return reply.code(202).send({ ok: true });
    },
  );
}
