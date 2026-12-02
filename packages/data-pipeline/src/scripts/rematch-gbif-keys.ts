// Re-matches every catalog species' GBIF key by its scientific name (pipeline/gbifRematch.ts), then
// fetches fresh occurrence stats only for species whose key changed or that have no records (0 or
// none). Everything else keeps its stored counts. GBIF answers are cached in gbif_response_cache
// for --cache-days, and fetched stats are stamped, so a rerun carries on where one stopped.
//
// Writes data/review/gbif-key-rematch.tsv: every key changed (old and new GBIF names and counts),
// every certain match held back because another species has the key, and every unsure match
// whose key differs from the stored one (left unchanged). Changes nothing without --apply; the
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
import { planKeyChanges, phylumHint, readMatch, type GbifMatch, type RematchRow } from "../pipeline/gbifRematch.js";

const PIPELINE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const REVIEW_TSV = path.join(PIPELINE_DIR, "data", "review", "gbif-key-rematch.tsv");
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
    }>(
      `SELECT s.id, s.scientific_name AS name, s.taxon_class AS grp, s.gbif_key::text AS key, s.common_name AS common,
              t.occurrence_count AS count
         FROM species s LEFT JOIN species_traits t ON t.species_id = s.id
        -- Negative keys stand in for species GBIF lacks (-inat_taxon_id, add-missing-species.ts).
        WHERE s.gbif_key > 0
        ORDER BY s.scientific_name LIMIT $1`,
      [limit],
    )
  ).rows.map((r): Row => ({ ...r, group: r.grp, gbifKey: Number(r.key) }));
  console.log(`[rematch-gbif-keys] matching ${rows.length} species by name`);

  const matches = new Map<string, GbifMatch>();
  let done = 0;
  await mapWithConcurrency(rows, concurrency, async (r) => {
    const hint = phylumHint(r.group);
    const url = `${GBIF}/match?strict=true&kingdom=Animalia${hint ? `&phylum=${hint}` : ""}&name=${encodeURIComponent(r.name)}`;
    try {
      matches.set(r.id, await gbifJson<GbifMatch>(url));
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
