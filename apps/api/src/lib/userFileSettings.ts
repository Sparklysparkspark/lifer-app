import {
  DEFAULT_FILING_RULES,
  DEFAULT_KEEP_FREE_GB,
  FILING_KINDS,
  MODE_FILING_PRESETS,
  isFolderLevel,
  isLayoutLevel,
  levelsAllowedFor,
  parseFolderNaming,
  tokensAllowedFor,
  tokensIn,
  type FilingRule,
  type FilingRules,
  type Mode,
} from "@lifer/shared";
import { pool } from "@lifer/core/db.js";

export interface UserFileSettings {
  /** Where each kind of file is filed (packages/shared/src/folderLayout.ts). */
  rules: FilingRules;
  namingStyles: string[];
}

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
const BRANCHES = ["event", "trip", "other"] as const;

/** A level the mode's rules may hold: taxon levels are Wildlife's alone, vehicle tokens Vehicles'. */
export function levelAllowed(level: string, mode: Mode): boolean {
  if (!isLayoutLevel(level)) return false;
  if (isFolderLevel(level)) return levelsAllowedFor(mode).includes(level);
  if (!level.startsWith("name:")) return true;
  const allowed = new Set<string>(tokensAllowedFor(mode));
  return tokensIn(level.slice(5)).every((t) => allowed.has(t.replace(/\?$/, "")));
}

const levelsOf = (v: unknown, mode: Mode) =>
  Array.isArray(v) ? [...new Set(v.filter((l): l is string => typeof l === "string" && levelAllowed(l, mode)))] : [];

/** A stored rule with anything unknown dropped, or null when it has no usable layout. Branches are
 *  read for modes other than Wildlife. */
export function parseFilingRule(v: unknown, mode: Mode = "wildlife"): FilingRule | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const levels = levelsOf(r.layout, mode);
  if (levels.length === 0) return null;
  const branches =
    mode !== "wildlife" && Array.isArray(r.branches)
      ? BRANCHES.flatMap((when) => {
          const b = (r.branches as unknown[]).find((x) => (x as { when?: unknown } | null)?.when === when);
          const bl = b ? levelsOf((b as { levels?: unknown }).levels, mode) : [];
          return bl.length > 0 ? [{ when, levels: bl }] : [];
        })
      : [];
  return {
    layout: levels,
    ...(branches.length > 0 ? { branches } : {}),
    topFolder: text(r.topFolder),
    subfolder: r.subfolder !== false,
    volumeIds: Array.isArray(r.volumeIds)
      ? [...new Set(r.volumeIds.filter((id): id is string => typeof id === "string" && !!id))]
      : [],
    multiDrive: r.multiDrive === "mirror" ? "mirror" : "fill",
    keepFreeGb:
      typeof r.keepFreeGb === "number" && r.keepFreeGb >= 0 && r.keepFreeGb <= 100_000
        ? r.keepFreeGb
        : DEFAULT_KEEP_FREE_GB,
    folder: text(r.folder),
    ...(parseFolderNaming(r.naming) ? { naming: parseFolderNaming(r.naming) } : {}),
  };
}

/** The mode's rules as stored, or its first preset for what isn't: Lifer's default for Wildlife,
 *  General's for a mode with no presets of its own (never taxon folders outside Wildlife). */
export function parseFilingRules(v: unknown, mode: Mode = "wildlife"): FilingRules {
  const stored = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const fallback =
    mode === "wildlife"
      ? DEFAULT_FILING_RULES.edit
      : (MODE_FILING_PRESETS[mode] ?? MODE_FILING_PRESETS.general)![0].rules.edit;
  const rules: FilingRules = { edit: parseFilingRule(stored.edit, mode) ?? fallback };
  for (const kind of FILING_KINDS) {
    if (kind === "edit") continue;
    const rule = parseFilingRule(stored[kind], mode);
    if (rule) rules[kind] = rule;
  }
  return rules;
}

// The per-user settings that decide where an original is filed and how its folder is named.
// Wildlife reads users.filing_rules; another mode its entry in users.mode_filing_rules.
export async function getUserFileSettings(userId: string, mode: Mode = "wildlife"): Promise<UserFileSettings> {
  const res = await pool.query<{ filing_rules: unknown; species_naming_styles: string[] | null }>(
    mode === "wildlife"
      ? `SELECT filing_rules, species_naming_styles FROM users WHERE id = $1`
      : `SELECT mode_filing_rules -> $2 AS filing_rules, species_naming_styles FROM users WHERE id = $1`,
    mode === "wildlife" ? [userId] : [userId, mode],
  );
  const row = res.rows[0];
  return { rules: parseFilingRules(row?.filing_rules, mode), namingStyles: row?.species_naming_styles ?? [] };
}
