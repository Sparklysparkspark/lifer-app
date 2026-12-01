// Finds main photos borrowed from another species and swaps each for the species' own first gallery
// photo. A main photo shared by species in different families is borrowed by every one of them
// whose own iNaturalist taxon shows a different default photo (a loose name search once gave the
// Eagle-Owl the Great Crested Grebe's photo; one Dickcissel picture sat on 13 unrelated birds).
// Species without an iNaturalist taxon are left alone: they're mostly older names of the owner.
//
//   DATABASE_URL=... APP_DATA_DIR=... npx tsx packages/data-pipeline/src/scripts/fix-borrowed-main-photos.ts [--apply]
// Without --apply it only reports.
import { pool } from "@lifer/core/db.js";
import { inatGet } from "../inatApi.js";
import { replaceMainPhoto } from "../lib/replaceMainPhoto.js";

interface Member {
  id: string;
  name: string;
  taxonId: number;
  url: string;
}

/** iNaturalist photo id from an open-data URL such as .../photos/556162413/medium.jpg. */
export function inatPhotoId(url: string): number | null {
  const m = url.match(/inaturalist[^/]*\/photos\/(\d+)\//);
  return m ? Number(m[1]) : null;
}

/** Members whose photo isn't their own taxon's default photo. */
export function borrowers(members: Member[], defaultPhoto: Map<number, number | null>): Member[] {
  return members.filter((m) => {
    const own = defaultPhoto.get(m.taxonId);
    // Unknown (taxon not returned) is not evidence of a wrong photo.
    if (own === undefined) return false;
    // A non-iNaturalist photo shared across families is never the taxon's own; the worst case
    // swaps a right photo for another of the species' own gallery photos.
    const photo = inatPhotoId(m.url);
    return photo === null || own !== photo;
  });
}

async function main() {
  const apply = process.argv.includes("--apply");
  const { rows } = await pool.query<Member>(
    `SELECT s.id, s.scientific_name AS name, s.inat_taxon_id AS "taxonId", s.reference_photo AS url
     FROM species s
     WHERE s.inat_taxon_id IS NOT NULL AND s.reference_photo IN (
       SELECT reference_photo FROM species WHERE reference_photo IS NOT NULL
       GROUP BY reference_photo HAVING count(DISTINCT family) > 1)`,
  );
  const defaultPhoto = new Map<number, number | null>();
  const ids = [...new Set(rows.map((r) => r.taxonId))];
  for (let i = 0; i < ids.length; i += 30) {
    const page = await inatGet<{ results: Array<{ id: number; name: string; default_photo?: { id: number } | null }> }>(
      `https://api.inaturalist.org/v1/taxa/${ids.slice(i, i + 30).join(",")}`,
    );
    for (const t of page.results) defaultPhoto.set(t.id, t.default_photo?.id ?? null);
  }
  const found = borrowers(rows, defaultPhoto);
  console.log(`[borrowed-photos] ${found.length} species show another species' main photo`);
  for (const m of found) console.log(`  ${m.name}: ${m.url}`);
  if (!apply) return;
  const counts = { promoted: 0, cleared: 0 };
  for (const m of found) counts[await replaceMainPhoto(m.id, [m.url])]++;
  console.log(`[borrowed-photos] ${counts.promoted} replaced from the gallery, ${counts.cleared} cleared`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
    .then(() => pool.end())
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
