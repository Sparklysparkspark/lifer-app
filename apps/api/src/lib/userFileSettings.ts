import {
  DEFAULT_FILING_RULES,
  DEFAULT_KEEP_FREE_GB,
  FILING_KINDS,
  isLayoutLevel,
  parseFolderNaming,
  type FilingRule,
  type FilingRules,
} from "@lifer/shared";
import { pool } from "@lifer/core/db.js";

export interface UserFileSettings {
  /** Where each kind of file is filed (packages/shared/src/folderLayout.ts). */
  rules: FilingRules;
  namingStyles: string[];
}

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);

/** A stored rule with anything unknown dropped, or null when it has no usable layout. */
export function parseFilingRule(v: unknown): FilingRule | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const layout = Array.isArray(r.layout) ? r.layout.filter((l): l is string => typeof l === "string") : [];
  const levels = [...new Set(layout.filter(isLayoutLevel))];
  if (levels.length === 0) return null;
  return {
    layout: levels,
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

export function parseFilingRules(v: unknown): FilingRules {
  const stored = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const rules: FilingRules = { edit: parseFilingRule(stored.edit) ?? DEFAULT_FILING_RULES.edit };
  for (const kind of FILING_KINDS) {
    if (kind === "edit") continue;
    const rule = parseFilingRule(stored[kind]);
    if (rule) rules[kind] = rule;
  }
  return rules;
}

// The per-user settings that decide where an original is filed and how its folder is named.
export async function getUserFileSettings(userId: string): Promise<UserFileSettings> {
  const res = await pool.query<{ filing_rules: unknown; species_naming_styles: string[] | null }>(
    `SELECT filing_rules, species_naming_styles FROM users WHERE id = $1`,
    [userId],
  );
  const row = res.rows[0];
  return { rules: parseFilingRules(row?.filing_rules), namingStyles: row?.species_naming_styles ?? [] };
}
