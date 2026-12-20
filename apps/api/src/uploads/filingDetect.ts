// Reads how someone already files their photos (packages/shared/src/folderLayoutDetect.ts) from the
// folders they pick: only folder and file names are read, never file contents, within a file cap and
// a time budget so a huge drive or a slow share still answers in seconds.
import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  DEFAULT_KEEP_FREE_GB,
  INAT_ICONIC_TAXON_LABEL,
  TAXON_CLASS_LABEL,
  detectFolderLayout,
  normaliseName,
  ruleLayoutFrom,
  type DetectInput,
  type FilingRule,
  type KindLayout,
  type NameHit,
  type NameKind,
  type NameLookup,
} from "@lifer/shared";
import { pool } from "@lifer/core/db.js";
import { DATA_DIR, SINGLE_USER_MODE } from "@lifer/core/config.js";
import { registerDrive, tagWithRegisteredVolume } from "../storageVolumes/resolve.js";
import { isSameVolumeAsDataDir, mountPathFor } from "../storageVolumes/volumeIdentity.js";

const LOOKUP_TTL_MS = 10 * 60_000;
let lookupCache: { at: number; map: Promise<Map<string, NameKind | NameHit>> } | null = null;

async function buildLookup(): Promise<Map<string, NameKind | NameHit>> {
  const map = new Map<string, NameKind | NameHit>();
  const put = (name: string | null | undefined, hit: NameKind | NameHit) => {
    const n = name ? normaliseName(name) : "";
    if (n.length > 1) map.set(n, hit);
  };
  const species = await pool.query<{
    names: string[];
    scientific_name: string;
    taxon_class: string | null;
    taxon_order: string | null;
    family: string | null;
  }>(
    `SELECT array_remove(array_cat(ARRAY[common_name, scientific_name], common_name_aliases), NULL) AS names,
            scientific_name, taxon_class, taxon_order, family
       FROM species`,
  );
  // Each name says what it stands for, so a family folder is known by the species inside it.
  for (const r of species.rows) {
    const hit: NameHit = {
      kind: "species",
      key: r.scientific_name,
      genus: r.scientific_name.split(" ")[0],
      ...(r.family ? { family: r.family } : {}),
      ...(r.taxon_order ? { order: r.taxon_order } : {}),
      ...(r.taxon_class ? { group: r.taxon_class } : {}),
    };
    for (const n of r.names) put(n, hit);
  }
  for (const r of species.rows) {
    const genus = r.scientific_name.split(" ")[0];
    if (!map.has(normaliseName(genus))) put(genus, { kind: "genus", key: genus });
  }
  // Later kinds win a name they share with a species: a folder named "Victoria" or "Jasper" is far
  // more often a place, and siblings settle the rest.
  for (const r of species.rows) {
    if (r.family) put(r.family, { kind: "family", key: r.family });
    if (r.taxon_order) put(r.taxon_order, { kind: "order", key: r.taxon_order });
  }
  const regions = await pool.query<{ name: string; aliases: string[] | null; country: boolean }>(
    // Countries carry an eBird or ISO country code; provinces are inside one.
    `WITH country AS (
       SELECT id FROM regions
        WHERE ebird_region_code ~ '^[A-Z]{2}$' OR EXISTS (SELECT 1 FROM unnest(external_codes) x WHERE x ~ '^[A-Z]{3}$')
     )
     SELECT name, aliases, id IN (SELECT id FROM country) AS country FROM regions
      WHERE id IN (SELECT id FROM country) OR ebird_region_code ~ '^[A-Z]{2}-'
         OR parent_id IN (SELECT id FROM country) OR home_country_id IN (SELECT id FROM country)`,
  );
  for (const r of regions.rows) {
    for (const n of [r.name, ...(r.aliases ?? [])]) put(n, r.country ? "country" : "province");
  }
  // A group stands for the taxon_class its species carry; Other Taxa store iNat's lowercased one.
  for (const [cls, label] of Object.entries(TAXON_CLASS_LABEL)) {
    put(label, { kind: "group", key: cls });
    put(cls.replace(/_/g, " "), { kind: "group", key: cls });
  }
  for (const [iconic, label] of Object.entries(INAT_ICONIC_TAXON_LABEL)) {
    put(label, { kind: "group", key: iconic.toLowerCase() });
    put(iconic.replace(/_/g, " "), { kind: "group", key: iconic.toLowerCase() });
  }
  return map;
}

/** Folder names the catalog and regions know: species (any naming), groups, orders, families,
 *  countries and provinces. Built once and kept a few minutes. */
export async function catalogNameLookup(): Promise<NameLookup> {
  const now = Date.now();
  if (!lookupCache || now - lookupCache.at > LOOKUP_TTL_MS) {
    const map = buildLookup();
    lookupCache = { at: now, map };
    map.catch(() => {
      if (lookupCache?.map === map) lookupCache = null;
    });
  }
  const map = await lookupCache.map;
  return (n) => map.get(n) ?? null;
}

// Folders that never hold someone's own filing: system, NAS and catalog-preview folders.
export const SKIP_DIR =
  /^(\.|@eaDir$|#recycle$|\$RECYCLE\.BIN$|System Volume Information$|.*\.(lrdata|photoslibrary)$)/i;
const MEDIA =
  /\.(cr2|cr3|crw|nef|nrw|arw|sr2|raf|rw2|orf|ori|pef|srw|x3f|rwl|mrw|erf|3fr|iiq|dng|mp4|mov|m4v|avi|mts|m2ts|mkv|jpe?g|tiff?|psd|psb|heic|heif|png|webp|avif)$/i;

export interface WalkLimits {
  maxFiles: number;
  /** Per folder: the structure matters, not how many frames one day holds. */
  perFolder: number;
  deadline: number;
}

/** File paths under `root`, relative and "/" separated, newest-named folders first. Each folder's
 *  files take the year its first file was modified, for a habit that changed over the years. */
export async function walkNames(
  root: string,
  limits: WalkLimits,
): Promise<{ inputs: DetectInput[]; complete: boolean }> {
  const inputs: DetectInput[] = [];
  const stack: string[] = [""];
  while (stack.length > 0) {
    if (inputs.length >= limits.maxFiles || Date.now() > limits.deadline) return { inputs, complete: false };
    const rel = stack.pop()!;
    let entries: Dirent[];
    try {
      entries = await readdir(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    const dirs: string[] = [];
    const files: string[] = [];
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!SKIP_DIR.test(e.name)) dirs.push(e.name);
      } else if (e.isFile() && MEDIA.test(e.name)) files.push(e.name);
    }
    const sample = files.slice(0, limits.perFolder);
    if (sample.length > 0) {
      const year = await stat(path.join(root, rel, sample[0])).then(
        (s) => s.mtime.getFullYear(),
        () => undefined,
      );
      for (const f of sample) inputs.push({ path: rel ? `${rel}/${f}` : f, ...(year ? { year } : {}) });
    }
    // Popped last-in first-out, so pushing oldest first reads "2024" before "2019".
    dirs.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    for (const d of dirs) stack.push(rel ? `${rel}/${d}` : d);
  }
  return { inputs, complete: true };
}

export interface DetectedKind extends KindLayout {
  /** The picked folder this kind was read from. */
  root: string;
  /** The drive it's on, when it's one Lifer knows. */
  driveLabel: string | null;
  /** Filing rule that keeps filing new files this way. */
  rule: FilingRule;
}

/** The drive and folder a filing rule under `root` names. An external drive Lifer doesn't know yet
 *  is added to Library locations, so the rule can ask for it by name when it's unplugged. */
async function whereFor(
  userId: string,
  root: string,
): Promise<{ volumeId: string | null; folder: string } & { label: string | null }> {
  let tag = await tagWithRegisteredVolume(userId, root);
  if (!tag.volumeId && SINGLE_USER_MODE) {
    const mount = await mountPathFor(root);
    if (mount !== "/" && !(await isSameVolumeAsDataDir(mount, DATA_DIR))) {
      await registerDrive(userId, root, path.basename(mount) || mount).catch(() => null);
      tag = await tagWithRegisteredVolume(userId, root);
    }
  }
  if (!tag.volumeId) return { volumeId: null, folder: root, label: null };
  const label = await pool.query<{ label: string }>(`SELECT label FROM storage_volumes WHERE id = $1`, [tag.volumeId]);
  const rel = (tag.volumeRelativePath ?? "").replace(/^[\\/]+/, "");
  return { volumeId: tag.volumeId, folder: rel || ".", label: label.rows[0]?.label ?? null };
}

const RANK = { organized: 2, partly: 1, unorganized: 0 } as const;
const score = (k: KindLayout) => RANK[k.verdict] * 1e9 + k.files * k.coverage;

/** How each kind of file is already filed across the picked folders: for each kind, the folder
 *  where it follows the clearest pattern. `folders` are already checked as allowed. */
export async function detectFiling(
  userId: string,
  folders: string[],
  budget = { maxFiles: 20_000, ms: 4000 },
): Promise<{ kinds: DetectedKind[]; scanned: number; complete: boolean }> {
  const lookup = await catalogNameLookup();
  const deadline = Date.now() + budget.ms;
  let scanned = 0;
  let complete = true;
  const best = new Map<string, { layout: KindLayout; root: string }>();
  for (const root of folders) {
    const share = Math.ceil(budget.maxFiles / folders.length);
    const walked = await walkNames(root, { maxFiles: share, perFolder: 40, deadline });
    scanned += walked.inputs.length;
    complete &&= walked.complete;
    for (const layout of detectFolderLayout(walked.inputs, lookup)) {
      const prev = best.get(layout.kind);
      if (!prev || score(layout) > score(prev.layout)) best.set(layout.kind, { layout, root });
    }
  }
  const kinds: DetectedKind[] = [];
  for (const { layout, root } of best.values()) {
    const where = layout.verdict === "unorganized" ? null : await whereFor(userId, root);
    kinds.push({
      ...layout,
      examples: layout.examples.map((e) => path.join(root, e)),
      root,
      driveLabel: where?.label ?? null,
      rule: {
        ...ruleLayoutFrom(layout),
        subfolder: false,
        volumeIds: where?.volumeId ? [where.volumeId] : [],
        multiDrive: "fill",
        keepFreeGb: DEFAULT_KEEP_FREE_GB,
        folder: where?.folder ?? root,
      },
    });
  }
  return { kinds, scanned, complete };
}
