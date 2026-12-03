// Re-matches every catalog species' GBIF key by its scientific name (pipeline/gbifRematch.ts), then
// fetches fresh occurrence stats only for species whose key changed or that have no records (0 or
// none). Everything else keeps its stored counts. GBIF answers are cached in gbif_response_cache
// for --cache-days, and fetched stats are stamped, so a rerun carries on where one stopped.
//
// Writes data/review/gbif-key-rematch.tsv: every key changed (old and new GBIF names and counts),
// every certain match held back because another species has the key, and every unsure match
// whose key differs from the stored one (left unchanged).
//
// Birds with no records, unsure synonym matches, tiny counts on 10+ country lists and every key
// about to move are then checked against eBird's name for their code and iNaturalist's name for
// their taxon: the key with the most records wins unless another catalog species holds it (a
// lump, whose few records of its own are set to 0, no data). Every decision goes to
// data/review/gbif-no-records-review.tsv. Changes nothing without --apply; the
// refresh command dumps the database first (or run src/scripts/backup.ts).
//
//   npx tsx src/scripts/rematch-gbif-keys.ts [--apply] [--limit=N] [--concurrency=4] [--cache-days=30]
//     [--recheck-after-days=30]   species with no records fetched within this many days are skipped
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { httpFetch } from "@lifer/core/lib/http.js";
import { mapWithConcurrency } from "@lifer/core/lib/concurrency.js";
import { pool } from "../db.js";
import {
  planKeyChanges,
  phylumHint,
  readMatch,
  resolveNoRecords,
  type GbifMatch,
  type NameCandidate,
  type RematchRow,
  type Resolution,
} from "../pipeline/gbifRematch.js";
import { loadEbird } from "./add-missing-species.js";

const PIPELINE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const REVIEW_TSV = path.join(PIPELINE_DIR, "data", "review", "gbif-key-rematch.tsv");
const RESOLVE_TSV = path.join(PIPELINE_DIR, "data", "review", "gbif-no-records-review.tsv");
const GBIF = "https://api.gbif.org/v1/species";

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const apply = process.argv.includes("--apply");
const limit = arg("limit") ? Number(arg("limit")) : null;
const concurrency = Number(arg("concurrency") ?? 4);
const cacheDays = Number(arg("cache-days") ?? 30);
const recheckAfterDays = Number(arg("recheck-after-days") ?? 30);

async function gbifJson<T>(url: string): Promise<T> {
  const res = await httpFetch(url, {
    maxRetries: 8,
    retryServerErrors: true,
    // About 20 requests a second at most, shared by every worker.
    paceMs: 50,
    cache: { table: "gbif_response_cache", maxAgeMs: cacheDays * 86_400_000 },
  });
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return (await res.json()) as T;
}

interface Row extends RematchRow {
  common: string | null;
  count: number | null;
  ebirdCode: string | null;
  inatId: number | null;
  hidden: boolean;
  widelyListed: boolean;
}

const matchUrl = (name: string, group: string | null) => {
  const hint = phylumHint(group);
  return `${GBIF}/match?strict=true&kingdom=Animalia${hint ? `&phylum=${hint}` : ""}&name=${encodeURIComponent(name)}`;
};

interface InatTaxon {
  name: string;
  is_active: boolean;
  extinct?: boolean;
  current_synonymous_taxon_ids?: number[] | null;
}

async function inatTaxon(id: number): Promise<InatTaxon | null> {
  const res = await httpFetch(`https://api.inaturalist.org/v1/taxa/${id}`, {
    maxRetries: 6,
    cache: { table: "inat_response_cache", maxAgeMs: cacheDays * 86_400_000 },
  });
  if (!res.ok) return null;
  return ((await res.json()) as { results?: InatTaxon[] }).results?.[0] ?? null;
}

interface Suspect {
  row: Row;
  why: string;
  res: Resolution;
  ebirdName: string;
  inatName: string;
  candidates: NameCandidate[];
}

// Birds GBIF has no records for, unsure synonym matches, tiny counts on 10+ country lists, and
// every key the name match would move: each gets the key with the most records among its own,
// eBird's and iNaturalist's names (gbifRematch.ts resolveNoRecords), so a rerun never moves a
// resolved key back.
async function resolveSuspects(rows: Row[], matches: Map<string, GbifMatch>, certain: Map<string, number>) {
  const suspects: Array<{ row: Row; why: string }> = [];
  for (const r of rows) {
    const m = matches.get(r.id);
    const planned = certain.has(r.id) && certain.get(r.id) !== r.gbifKey;
    const why = planned
      ? "key would change"
      : r.group === "aves" && r.count === 0
        ? "bird with no records"
        : m?.status === "SYNONYM" && m.usageKey !== r.gbifKey
          ? "GBIF synonym"
          : r.widelyListed
            ? "under 20 records, 10+ countries"
            : null;
    if (why) suspects.push({ row: r, why });
  }
  const ebird = loadEbird().filter((e) => e.category === "species");
  const ebirdByCode = new Map(ebird.map((e) => [e.code, e]));
  const ebirdByName = new Map(ebird.map((e) => [e.sci, e]));
  const holder = new Map(rows.map((r) => [r.gbifKey, r]));
  const byName = new Map(rows.map((r) => [r.name, r]));
  const label = (r: Row) => (r.common ? `${r.common} (${r.name})` : r.name);
  const counts = new Map<number, number | null>();
  const countFor = async (key: number) => {
    if (!counts.has(key)) {
      const c = await gbifJson<{ count?: number }>(
        `${GBIF.replace("/species", "/occurrence")}/search?taxonKey=${key}&limit=0`,
      ).catch(() => null);
      counts.set(key, c?.count ?? null);
    }
    return counts.get(key)!;
  };
  console.log(`[rematch-gbif-keys] resolving ${suspects.length} species with no, few or moving records`);

  const out = new Map<string, Suspect>();
  await mapWithConcurrency(suspects, concurrency, async ({ row: r, why }) => {
    const eb = (r.ebirdCode ? ebirdByCode.get(r.ebirdCode) : undefined) ?? ebirdByName.get(r.name);
    let inat = r.inatId ? await inatTaxon(r.inatId) : null;
    // An inactive iNaturalist taxon was swapped: its one successor carries the current name.
    const next = inat && !inat.is_active ? inat.current_synonymous_taxon_ids : null;
    if (next?.length === 1) inat = await inatTaxon(next[0]);
    else if (next) inat = null;

    const names = new Map<string, string>([[r.name, "own name"]]);
    if (eb && !names.has(eb.sci)) names.set(eb.sci, "eBird");
    if (inat?.is_active && !names.has(inat.name)) names.set(inat.name, "iNaturalist");
    const candidates: NameCandidate[] = [];
    for (const [name, source] of names) {
      const m =
        name === r.name ? matches.get(r.id) : await gbifJson<GbifMatch>(matchUrl(name, r.group)).catch(() => undefined);
      const read = m ? readMatch(name, r.group, m) : null;
      const key = read && "key" in read ? read.key : null;
      const other = (key != null ? holder.get(key) : undefined) ?? (name !== r.name ? byName.get(name) : undefined);
      const heldBy = other && other.id !== r.id ? label(other) : null;
      const count =
        key == null
          ? null
          : key === r.gbifKey
            ? Math.max(r.count ?? 0, (await countFor(key)) ?? 0)
            : await countFor(key);
      candidates.push({ name, source, key, count, heldBy });
      // A GBIF synonym: only to name the catalog species GBIF lumps it with.
      if (
        m?.status === "SYNONYM" &&
        m.speciesKey != null &&
        holder.get(m.speciesKey) &&
        holder.get(m.speciesKey)!.id !== r.id
      )
        candidates.push({
          name: m.species ?? String(m.speciesKey),
          source: "GBIF accepted name",
          key: m.speciesKey,
          count: await countFor(m.speciesKey),
          heldBy: label(holder.get(m.speciesKey)!),
        });
    }
    const extinctBy = eb?.extinct ? "eBird marks it extinct" : inat?.extinct ? "iNaturalist marks it extinct" : null;
    const res = resolveNoRecords({
      storedKey: r.gbifKey,
      storedCount: r.count,
      extinctBy,
      catalogHidden: r.hidden,
      living: Boolean(eb) || Boolean(inat?.is_active),
      candidates,
    });
    out.set(r.id, { row: r, why, res, ebirdName: eb?.sci ?? "", inatName: inat?.name ?? "", candidates });
  });

  const cell = (v: unknown) => (v == null ? "" : String(v).replace(/[\t\n]/g, " "));
  const lines = [
    [
      "decision",
      "kind",
      "checked_because",
      "scientific_name",
      "common_name",
      "group",
      "stored_key",
      "stored_count",
      "new_key",
      "ebird_name",
      "inat_name",
      "candidates",
      "note",
    ].join("\t"),
  ];
  const sorted = [...out.values()].sort(
    (a, b) => a.res.kind.localeCompare(b.res.kind) || a.row.name.localeCompare(b.row.name),
  );
  for (const s of sorted)
    lines.push(
      [
        s.res.action === "fix"
          ? apply
            ? "key changed"
            : "would change key"
          : s.res.kind === "lumped" && (s.row.count ?? 0) > 0
            ? apply
              ? "count set to 0"
              : "would set count to 0"
            : "left as is",
        s.res.kind,
        s.why,
        s.row.name,
        s.row.common,
        s.row.group,
        s.row.gbifKey,
        s.row.count,
        s.res.action === "fix" ? s.res.key : "",
        s.ebirdName,
        s.inatName,
        s.candidates
          .filter((c) => c.name !== s.row.name || c.key !== s.row.gbifKey)
          .map(
            (c) =>
              `${c.name} [${c.source}] key ${c.key ?? "none"}, ${c.count ?? 0} records${c.heldBy ? `, held by ${c.heldBy}` : ""}`,
          )
          .join("; "),
        s.res.note,
      ]
        .map(cell)
        .join("\t"),
    );
  mkdirSync(path.dirname(RESOLVE_TSV), { recursive: true });
  writeFileSync(RESOLVE_TSV, lines.join("\n") + "\n");
  const kinds = new Map<string, number>();
  for (const s of out.values()) kinds.set(`${s.why}: ${s.res.kind}`, (kinds.get(`${s.why}: ${s.res.kind}`) ?? 0) + 1);
  for (const [k, n] of [...kinds].sort()) console.log(`  ${k}: ${n}`);
  console.log(`[rematch-gbif-keys] resolved: ${path.relative(PIPELINE_DIR, RESOLVE_TSV)}`);
  return out;
}

async function main() {
  const rows = (
    await pool.query<{
      id: string;
      name: string;
      grp: string | null;
      key: string;
      common: string | null;
      count: number | null;
      ebird_code: string | null;
      inat_taxon_id: number | null;
      hidden: boolean | null;
      widely_listed: boolean;
    }>(
      `SELECT s.id, s.scientific_name AS name, s.taxon_class AS grp, s.gbif_key::text AS key, s.common_name AS common,
              t.occurrence_count AS count, s.ebird_code, s.inat_taxon_id, t.fully_extinct AS hidden,
              -- A tiny count on 10+ country lists (apps/api obscurity.ts WIDELY_LISTED_SQL).
              CASE WHEN t.occurrence_count BETWEEN 1 AND 19 THEN (SELECT count(*) FROM (
                SELECT 1 FROM region_species wl JOIN regions wr ON wr.id = wl.region_id
                JOIN regions wp ON wp.id = wr.parent_id
                WHERE wl.species_id = s.id AND NOT wl.is_vagrant
                  AND cardinality(wr.external_codes) > 0 AND cardinality(wp.external_codes) = 0
                LIMIT 10) wl) >= 10 ELSE false END AS widely_listed
         FROM species s LEFT JOIN species_traits t ON t.species_id = s.id
        -- Negative keys stand in for species GBIF lacks (-inat_taxon_id, add-missing-species.ts).
        WHERE s.gbif_key > 0
        ORDER BY s.scientific_name LIMIT $1`,
      [limit],
    )
  ).rows.map((r): Row => ({
    ...r,
    group: r.grp,
    gbifKey: Number(r.key),
    ebirdCode: r.ebird_code,
    inatId: r.inat_taxon_id,
    hidden: r.hidden === true,
    widelyListed: r.widely_listed,
  }));
  console.log(`[rematch-gbif-keys] matching ${rows.length} species by name`);

  const matches = new Map<string, GbifMatch>();
  let done = 0;
  await mapWithConcurrency(rows, concurrency, async (r) => {
    try {
      matches.set(r.id, await gbifJson<GbifMatch>(matchUrl(r.name, r.group)));
    } catch (err) {
      console.error(`  ${r.name}: ${(err as Error).message}`);
    }
    if (++done % 5000 === 0) console.log(`[rematch-gbif-keys] ${done}/${rows.length}`);
  });

  const certain = new Map<string, number>();
  const unsure: Array<{ row: Row; match: GbifMatch; reason: string }> = [];
  for (const r of rows) {
    const m = matches.get(r.id);
    if (!m) continue;
    const read = readMatch(r.name, r.group, m);
    if ("key" in read) certain.set(r.id, read.key);
    // An unsure match already on the stored key needs no review.
    else if (m.usageKey != null && m.usageKey !== r.gbifKey) unsure.push({ row: r, match: m, reason: read.reason });
  }
  const resolved = await resolveSuspects(rows, matches, certain);
  for (const [id, s] of resolved) certain.set(id, s.res.action === "fix" ? s.res.key : s.row.gbifKey);
  const { changes, conflicts } = planKeyChanges(rows, certain);
  const unmatched = rows.length - matches.size;
  console.log(
    `[rematch-gbif-keys] ${certain.size} certain matches: ${changes.length} keys to change, ${conflicts.length} held by ` +
      `another species; ${unsure.length} unsure matches on another key left unchanged; ${unmatched} not answered`,
  );

  // The old key's GBIF name, to show what each species had been matched to.
  const oldNames = new Map<number, string>();
  await mapWithConcurrency([...changes, ...conflicts], concurrency, async (c) => {
    const u = await gbifJson<{ scientificName?: string }>(`${GBIF}/${c.oldKey}`).catch(() => null);
    oldNames.set(c.oldKey, u?.scientificName ?? "(gone)");
  });

  if (apply && changes.length > 0) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const ids = changes.map((c) => c.id);
      // Keys are unique and may swap between species: park the movers first, far below the
      // negative placeholder keys.
      await client.query(`UPDATE species SET gbif_key = -gbif_key - 1e15::bigint WHERE id = ANY($1::uuid[])`, [ids]);
      await client.query(
        `UPDATE species s SET gbif_key = v.key FROM unnest($1::uuid[], $2::bigint[]) AS v(id, key) WHERE s.id = v.id`,
        [ids, changes.map((c) => c.newKey)],
      );
      // The old stats counted another taxon: cleared, so the fetch below refills them.
      await client.query(
        `UPDATE species_traits SET occurrence_count = NULL, last_occurrence_year = NULL, occurrence_checked_at = NULL
          WHERE species_id = ANY($1::uuid[])`,
        [ids],
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    console.log(`[rematch-gbif-keys] ${changes.length} keys changed`);
  }
  if (apply) {
    execFileSync(
      "npx",
      ["tsx", "src/scripts/fetch-occurrence-stats.ts", "--no-data", `--recheck-after-days=${recheckAfterDays}`],
      { cwd: PIPELINE_DIR, stdio: "inherit" },
    );
    // A lumped species' few records under its own name aren't its count (Rainbow Lorikeet's are
    // counted under Coconut Lorikeet's key): 0 reads as no data, never as rarely recorded.
    const lumped = [...resolved.values()].filter((s) => s.res.kind === "lumped" && (s.row.count ?? 0) > 0);
    await pool.query(
      `UPDATE species_traits SET occurrence_count = 0, last_occurrence_year = NULL WHERE species_id = ANY($1::uuid[])`,
      [lumped.map((s) => s.row.id)],
    );
    if (lumped.length > 0) console.log(`[rematch-gbif-keys] ${lumped.length} lumped species' counts set to 0`);
  }

  const counts = new Map(
    (
      await pool.query<{ species_id: string; occurrence_count: number | null }>(
        `SELECT species_id, occurrence_count FROM species_traits WHERE species_id = ANY($1::uuid[])`,
        [[...changes, ...conflicts].map((c) => c.id)],
      )
    ).rows.map((r) => [r.species_id, r.occurrence_count]),
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const cell = (v: unknown) => (v == null ? "" : String(v).replace(/[\t\n]/g, " "));
  const lines = [
    [
      "action",
      "scientific_name",
      "common_name",
      "group",
      "old_key",
      "old_gbif_name",
      "old_count",
      "new_key",
      "new_gbif_name",
      "new_count",
      "note",
    ].join("\t"),
  ];
  const line = (action: string, r: Row, m: GbifMatch | undefined, oldName: string, newCount: unknown, note: string) =>
    lines.push(
      [action, r.name, r.common, r.group, r.gbifKey, oldName, r.count, m?.usageKey, m?.scientificName, newCount, note]
        .map(cell)
        .join("\t"),
    );
  for (const c of changes)
    line(
      apply ? "changed" : "would change",
      byId.get(c.id)!,
      matches.get(c.id),
      oldNames.get(c.oldKey)!,
      apply ? counts.get(c.id) : "",
      "",
    );
  for (const c of conflicts) {
    const held = byId.get(c.heldBy)?.name ?? c.heldBy;
    line("kept, key taken", byId.get(c.id)!, matches.get(c.id), oldNames.get(c.oldKey)!, "", `new key is on ${held}`);
  }
  for (const u of unsure) line("kept, unsure", u.row, u.match, "", "", u.reason);
  mkdirSync(path.dirname(REVIEW_TSV), { recursive: true });
  writeFileSync(REVIEW_TSV, lines.join("\n") + "\n");
  console.log(`[rematch-gbif-keys] review: ${path.relative(PIPELINE_DIR, REVIEW_TSV)}`);
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
