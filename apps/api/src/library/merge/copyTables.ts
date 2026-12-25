// Copies one table's rows from another library's database into this one, with no per-table code:
// rows are read in key order, their ids mapped to the rows they match here, their app-data paths
// and secrets carried over, and written with ON CONFLICT DO NOTHING, so a rerun adds nothing.
// A reference to a row that isn't here is cleared when the column allows it; otherwise the row
// is left out and recorded. Every row added is recorded in library_merge_log.
import path from "node:path";
import type { Pool, PoolClient } from "pg";
import { SECRET_CONTEXT, type SecretBox } from "../../lib/secretBox.js";
import type { CopiedTable } from "./mergePlan.js";

type Db = Pick<Pool | PoolClient, "query">;
type Row = Record<string, unknown>;

export interface Fk {
  columns: string[];
  refTable: string;
  refColumns: string[];
  /** Postgres's confdeltype: 'a' no action, 'r' restrict, 'c' cascade, 'n' set null, 'd' default. */
  onDelete: string;
}
export interface TableMeta {
  name: string;
  columns: { name: string; type: string; notNull: boolean }[];
  pk: string[];
  fks: Fk[];
}

export const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Every ordinary table of the public schema, with its writable columns, primary key and foreign keys. */
export async function readSchema(db: Db): Promise<Map<string, TableMeta>> {
  const cols = await db.query<{ t: string; c: string; type: string; not_null: boolean }>(
    `SELECT c.relname AS t, a.attname AS c, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS not_null
     FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
       AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
     ORDER BY c.relname, a.attnum`,
  );
  const tables = new Map<string, TableMeta>();
  for (const r of cols.rows) {
    let t = tables.get(r.t);
    if (!t) tables.set(r.t, (t = { name: r.t, columns: [], pk: [], fks: [] }));
    t.columns.push({ name: r.c, type: r.type, notNull: r.not_null });
  }
  const keys = await db.query<{
    t: string;
    kind: string;
    cols: string[];
    ref: string | null;
    ref_cols: string[];
    on_delete: string;
  }>(
    `SELECT k.conrelid::regclass::text AS t, k.contype AS kind, k.confdeltype::text AS on_delete,
       ARRAY(SELECT a.attname FROM unnest(k.conkey) WITH ORDINALITY u(n, i)
             JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.n ORDER BY u.i)::text[] AS cols,
       k.confrelid::regclass::text AS ref,
       ARRAY(SELECT a.attname FROM unnest(k.confkey) WITH ORDINALITY u(n, i)
             JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = u.n ORDER BY u.i)::text[] AS ref_cols
     FROM pg_constraint k WHERE k.connamespace = 'public'::regnamespace AND k.contype IN ('p', 'f')
     ORDER BY k.conname`,
  );
  for (const k of keys.rows) {
    const t = tables.get(k.t);
    if (!t) continue;
    if (k.kind === "p") t.pk = k.cols;
    else t.fks.push({ columns: k.cols, refTable: k.ref!, refColumns: k.ref_cols, onDelete: k.on_delete });
  }
  return tables;
}

/** Tables in an order where every row's parents are copied before it. A cycle (a photo's shown
 *  version, a trip's cover) is broken at nullable references, which are filled in once the table
 *  they point at is copied: the returned `deferred` columns. */
export function copyOrder(
  schema: Map<string, TableMeta>,
  tables: string[],
): { order: string[]; deferred: Map<string, Fk[]> } {
  const todo = new Set(tables);
  const done = new Set<string>();
  const order: string[] = [];
  const deferred = new Map<string, Fk[]>();
  const nullable = (t: TableMeta, fk: Fk) => fk.columns.every((c) => !t.columns.find((col) => col.name === c)?.notNull);
  // References to tables outside the copy (the catalog, users) and to itself don't order anything.
  const waiting = (t: TableMeta) =>
    t.fks.filter((fk) => fk.refTable !== t.name && todo.has(fk.refTable) && !done.has(fk.refTable));
  while (todo.size > done.size) {
    const left = [...todo].filter((t) => !done.has(t)).sort();
    let next = left.find((t) => waiting(schema.get(t)!).length === 0);
    if (!next) {
      // A table on a cycle whose wait is only on nullable references, the fewest of them. One that
      // merely waits on a cycle (an original on its photo) waits on.
      const onCycle = (start: string) => {
        const seen = new Set<string>();
        const stack = waiting(schema.get(start)!).map((fk) => fk.refTable);
        while (stack.length > 0) {
          const t = stack.pop()!;
          if (t === start) return true;
          if (seen.has(t)) continue;
          seen.add(t);
          stack.push(...waiting(schema.get(t)!).map((fk) => fk.refTable));
        }
        return false;
      };
      const candidates = left
        .map((t) => ({ t, fks: waiting(schema.get(t)!) }))
        .filter(
          ({ t, fks }) => onCycle(t) && fks.every((fk) => fk.columns.length === 1 && nullable(schema.get(t)!, fk)),
        )
        .sort((a, b) => a.fks.length - b.fks.length);
      if (!candidates[0]) throw new Error(`No copy order for ${left.join(", ")}`);
      next = candidates[0].t;
      deferred.set(next, candidates[0].fks);
    }
    done.add(next);
    order.push(next);
  }
  return { order, deferred };
}

/** Everything one table's copy needs from the merge around it. */
export interface CopyContext {
  target: PoolClient;
  mergeId: string;
  schema: Map<string, TableMeta>;
  /** Per table, a source primary key to the row here it is (users, matched photos, drives...). */
  maps: Map<string, Map<string, string>>;
  sourceAppData: string;
  targetAppData: string;
  sourceBox: SecretBox;
  targetBox: SecretBox;
}

const SECRET_PREFIX = "lifer-enc:";
const contexts = Object.values(SECRET_CONTEXT);

/** A row from the other library as it should be written here, or null when one of its secrets
 *  can't be read with the other library's key (never copied unreadable). */
export function carryRow(ctx: CopyContext, meta: TableMeta, row: Row, plan: CopiedTable): Row | null {
  const out: Row = { ...row };
  for (const fk of meta.fks) {
    if (fk.columns.length !== 1) continue;
    const map = ctx.maps.get(fk.refTable);
    const value = out[fk.columns[0]];
    if (map && typeof value === "string") out[fk.columns[0]] = map.get(value) ?? value;
  }
  // Merged rows are this library's own: a linked server gets them on the next push.
  if ("pushed_at" in out) out.pushed_at = null;
  if ("remote_id" in out) out.remote_id = null;
  if ("remote_updated_at" in out) out.remote_updated_at = null;
  if ("origin" in out) out.origin = "local";
  Object.assign(out, plan.set);
  const oldPrefix = ctx.sourceAppData + path.sep;
  for (const [key, value] of Object.entries(out)) {
    if (typeof value !== "string") continue;
    if (value.startsWith(oldPrefix) && ctx.sourceAppData !== ctx.targetAppData)
      out[key] = ctx.targetAppData + path.sep + value.slice(oldPrefix.length);
    else if (value.startsWith(SECRET_PREFIX)) {
      const carried = reseal(ctx, value);
      if (carried === null) return null;
      out[key] = carried;
    }
  }
  return out;
}

// The value's purpose is bound into it, so the one that decrypts it is the one to seal it with here.
function reseal(ctx: CopyContext, value: string): string | null {
  for (const context of contexts) {
    let plain: string;
    try {
      plain = ctx.sourceBox.decrypt(value, context);
    } catch {
      continue;
    }
    return ctx.targetBox.encrypt(plain, context);
  }
  return null;
}

export const keyJson = (cols: string[], alias: string) =>
  `jsonb_build_object(${cols.map((c) => `'${c}', ${alias}.${q(c)}`).join(", ")})`;

/** The SQL condition that a row's references all point at rows here (MATCH SIMPLE: one null
 *  column in a composite reference lets it through, as Postgres does). */
function refersToExisting(fk: Fk, alias: string): string {
  const anyNull = fk.columns.map((c) => `${alias}.${q(c)} IS NULL`).join(" OR ");
  const join = fk.columns.map((c, i) => `p.${q(fk.refColumns[i])} = ${alias}.${q(c)}`).join(" AND ");
  return `(${anyNull} OR EXISTS (SELECT 1 FROM ${q(fk.refTable)} p WHERE ${join}))`;
}

/** Maps rows that are already here under another key (a drive by its volume id, a species by
 *  name), and returns the rest. */
export async function matchExisting(ctx: CopyContext, meta: TableMeta, plan: CopiedTable, rows: Row[]): Promise<Row[]> {
  if (!plan.match || rows.length === 0 || meta.pk.length !== 1) return rows;
  const pk = meta.pk[0];
  const map = ctx.maps.get(meta.name) ?? new Map<string, string>();
  ctx.maps.set(meta.name, map);
  const left = new Map(rows.map((r) => [String(r[pk]), r]));
  for (const keys of [[`$.${q(pk)}`], ...plan.match]) {
    if (left.size === 0) break;
    // The first key with "=", so an index on it is used; it must be non-null to match anyway.
    const on = keys
      .map((k, i) => `${k.replaceAll("$", "r")} ${i === 0 ? "=" : "IS NOT DISTINCT FROM"} ${k.replaceAll("$", "t")}`)
      .join(" AND ");
    const res = await ctx.target.query<{ src: string; dst: string }>(
      `SELECT DISTINCT ON (r.${q(pk)}) r.${q(pk)}::text AS src, t.${q(pk)}::text AS dst
       FROM jsonb_populate_recordset(NULL::${q(meta.name)}, $1::jsonb) r JOIN ${q(meta.name)} t ON ${on}
       ORDER BY r.${q(pk)}, t.${q(pk)}`,
      [JSON.stringify([...left.values()])],
    );
    for (const m of res.rows) {
      map.set(m.src, m.dst);
      left.delete(m.src);
    }
  }
  return [...left.values()];
}

/** Writes rows (already carried) into the table here; returns how many were added. Rows whose
 *  required references point nowhere are recorded as dropped. */
export async function insertRows(
  ctx: CopyContext,
  meta: TableMeta,
  plan: CopiedTable,
  rows: Row[],
  deferred: Fk[] = [],
): Promise<number> {
  if (rows.length === 0) return 0;
  const deferredCols = new Set(deferred.map((fk) => fk.columns[0]));
  const nullable = new Set(meta.columns.filter((c) => !c.notNull).map((c) => c.name));
  const required = meta.fks.filter((fk) => !(fk.columns.length === 1 && nullable.has(fk.columns[0])));
  const exprs = meta.columns.map(({ name }) => {
    if (deferredCols.has(name)) return "NULL";
    if (plan.sql?.[name]) return plan.sql[name];
    const fk = meta.fks.find((f) => f.columns.length === 1 && f.columns[0] === name && nullable.has(name));
    return fk ? `CASE WHEN ${refersToExisting(fk, "r")} THEN r.${q(name)} END` : `r.${q(name)}`;
  });
  const ok = required.map((fk) => refersToExisting(fk, "r")).join(" AND ") || "true";
  const key = meta.pk.length > 0 ? meta.pk : meta.columns.map((c) => c.name);
  const res = await ctx.target.query<{ added: string }>(
    `WITH r AS (SELECT * FROM jsonb_populate_recordset(NULL::${q(meta.name)}, $1::jsonb)),
     ins AS (INSERT INTO ${q(meta.name)} (${meta.columns.map((c) => q(c.name)).join(", ")})
             SELECT ${exprs.join(", ")} FROM r WHERE ${ok} ON CONFLICT DO NOTHING RETURNING ${key.map(q).join(", ")}),
     added AS (INSERT INTO library_merge_log (merge_id, table_name, action, row_key)
               SELECT $2, $3, 'added', ${keyJson(key, "ins")} FROM ins ON CONFLICT DO NOTHING),
     dropped AS (INSERT INTO library_merge_log (merge_id, table_name, action, source_key, detail)
                 SELECT $2, $3, 'dropped', ${keyJson(key, "r")}, '{"reason":"refers to a row that did not come over"}'::jsonb
                 FROM r WHERE NOT (${ok}) ON CONFLICT DO NOTHING)
     SELECT count(*)::text AS added FROM ins`,
    [JSON.stringify(rows), ctx.mergeId, meta.name],
  );
  return Number(res.rows[0].added);
}

/** Records rows left out: by default because a secret in them can't be read here. */
export async function recordLeftOut(
  ctx: CopyContext,
  meta: TableMeta,
  rows: Row[],
  action = "secret-dropped",
  detail: Record<string, string> | null = null,
): Promise<void> {
  if (rows.length === 0) return;
  const key = meta.pk.length > 0 ? meta.pk : meta.columns.map((c) => c.name);
  await ctx.target.query(
    `INSERT INTO library_merge_log (merge_id, table_name, action, source_key, detail)
     SELECT $2, $3, $4, ${keyJson(key, "r")}, $5
     FROM jsonb_populate_recordset(NULL::${q(meta.name)}, $1::jsonb) r ON CONFLICT DO NOTHING`,
    [JSON.stringify(rows), ctx.mergeId, meta.name, action, detail],
  );
}

/** Fills in references left empty to break a cycle, on the rows this merge added, once the
 *  table they point at is here. `rows` are the source's rows, carried. */
export async function fillDeferred(ctx: CopyContext, meta: TableMeta, fks: Fk[], rows: Row[]): Promise<void> {
  if (rows.length === 0 || fks.length === 0) return;
  const sets = fks
    .map((fk) => {
      const c = q(fk.columns[0]);
      return `${c} = CASE WHEN t.${c} IS NULL AND ${refersToExisting(fk, "r")} THEN r.${c} ELSE t.${c} END`;
    })
    .join(", ");
  await ctx.target.query(
    `UPDATE ${q(meta.name)} t SET ${sets}
     FROM jsonb_populate_recordset(NULL::${q(meta.name)}, $1::jsonb) r
     WHERE ${meta.pk.map((c) => `t.${q(c)} = r.${q(c)}`).join(" AND ")}
       AND EXISTS (SELECT 1 FROM library_merge_log l WHERE l.merge_id = $2 AND l.table_name = $3
                   AND l.action = 'added' AND l.row_key = ${keyJson(meta.pk, "t")})`,
    [JSON.stringify(rows), ctx.mergeId, meta.name],
  );
}

/** One page of a source table in primary key order, after `after` (the last page's last key). */
export async function readPage(
  source: Db,
  meta: TableMeta,
  after: unknown[] | null,
  limit: number,
  where = "true",
): Promise<Row[]> {
  // A table with no primary key is read whole (only small ones have none).
  if (meta.pk.length === 0) {
    if (after) return [];
    return (await source.query<{ r: Row }>(`SELECT to_jsonb(t) AS r FROM ${q(meta.name)} t WHERE ${where}`)).rows.map(
      (x) => x.r,
    );
  }
  const types = meta.pk.map((c) => meta.columns.find((col) => col.name === c)!.type);
  const cols = meta.pk.map((c) => `t.${q(c)}`).join(", ");
  const res = await source.query<{ r: Row }>(
    `SELECT to_jsonb(t) AS r FROM ${q(meta.name)} t
     WHERE ${where} ${after ? `AND (${cols}) > (${types.map((ty, i) => `$${i + 1}::${ty}`).join(", ")})` : ""}
     ORDER BY ${cols} LIMIT ${limit}`,
    after ?? [],
  );
  return res.rows.map((x) => x.r);
}
