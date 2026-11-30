// Writes packages/core/src/species/captiveSpecies.json: the animals iNaturalist users most often
// record as captive (zoos, aquariums, pets), so species matching can offer them anywhere when a
// photo looks taken in captivity. Rerun before a catalog update; one command, a few dozen requests.
//
// Usage: npx tsx packages/data-pipeline/src/scripts/build-captive-species.ts [--min=30]
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { httpFetch } from "@lifer/core/lib/http.js";

// Below about this many captive records the list turns to insects in collections and one-off
// mislabelled wild sightings.
const minArg = process.argv.find((a) => a.startsWith("--min="));
const MIN_COUNT = minArg ? Number(minArg.slice(6)) : 30;
const PER_PAGE = 500;
// iNaturalist serves at most 10,000 results per query.
const MAX_PAGES = 20;

interface CountRow {
  count: number;
  taxon: { id: number; name: string; rank: string };
}

async function main() {
  const species: Array<[inatTaxonId: number, name: string, captiveRecords: number]> = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url =
      `https://api.inaturalist.org/v1/observations/species_counts?captive=true&taxon_id=1` +
      `&per_page=${PER_PAGE}&page=${page}`;
    const res = await httpFetch(url, { maxRetries: 6, timeoutMs: 120_000 });
    if (!res.ok) throw new Error(`iNaturalist answered ${res.status} for page ${page}`);
    const rows = ((await res.json()) as { results: CountRow[] }).results;
    for (const r of rows)
      if (r.count >= MIN_COUNT && r.taxon.rank === "species" && r.taxon.name !== "Homo sapiens")
        species.push([r.taxon.id, r.taxon.name, r.count]);
    if (rows.length < PER_PAGE || rows[rows.length - 1].count < MIN_COUNT) break;
  }
  const out = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../core/src/species/captiveSpecies.json",
  );
  writeFileSync(
    out,
    JSON.stringify({ source: "iNaturalist captive observations", minCount: MIN_COUNT, species }) + "\n",
  );
  console.log(`[captive-species] wrote ${species.length} species to ${out}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
