import type { TFunction } from "i18next";
import {
  DEFAULT_FILING_RULES,
  formatDatePattern,
  type FilingKind,
  type FilingRule,
  type FilingRules,
  type FolderLayoutPreset,
  type FolderLevel,
} from "@lifer/shared";
import type { ApiResponse } from "../api/client";
import type { StorageVolume } from "../hooks/useStorageVolumes";
import { pickFolderNative } from "./pickFolderNative";

export type DetectedFiling = ApiResponse<"/settings/filing-rules/detect", "post">;
export type DetectedKind = DetectedFiling["kinds"][number];

/** Whether the rules are still the ones every new library starts with. */
export function isDefaultFiling(rules: FilingRules): boolean {
  const [e, d] = [rules.edit, DEFAULT_FILING_RULES.edit];
  return (
    Object.keys(rules).length === 1 &&
    e.layout.join("/") === d.layout.join("/") &&
    !e.topFolder &&
    e.subfolder &&
    e.volumeIds.length === 0 &&
    !e.folder
  );
}

/** The rules with each kind found in the user's folders kept as it is. */
export function keepDetected(rules: FilingRules, kinds: DetectedKind[]): FilingRules {
  const next: FilingRules = { ...rules };
  for (const k of followed(kinds)) next[k.kind] = k.rule;
  return next;
}

/** The kinds that follow a pattern Lifer can keep, RAWs first. */
export function followed(kinds: DetectedKind[]): DetectedKind[] {
  const order = { raw: 0, edit: 1, video: 2 };
  return kinds.filter((k) => k.verdict !== "unorganized").sort((a, b) => order[a.kind] - order[b.kind]);
}

// Literal keys, so the i18n check sees each one used.
export const LEVEL_WORD: Record<string, string> = {
  year: "filing.levels.year",
  month: "filing.levels.month",
  day: "filing.levels.day",
  date: "filing.levels.date",
  trip: "filing.levels.trip",
  species: "filing.levels.species",
  group: "filing.levels.group",
  order: "filing.levels.order",
  family: "filing.levels.family",
  genus: "filing.levels.genus",
  country: "filing.levels.country",
  province: "filing.levels.province",
  place: "filing.levels.place",
};

const LEVEL_LABEL: Record<FolderLevel, string> = {
  wildlifeYear: "settings.library.folderLayout.levels.wildlifeYear",
  year: "settings.library.folderLayout.levels.year",
  month: "settings.library.folderLayout.levels.month",
  date: "settings.library.folderLayout.levels.date",
  trip: "settings.library.folderLayout.levels.trip",
  country: "settings.library.folderLayout.levels.country",
  province: "settings.library.folderLayout.levels.province",
  place: "settings.library.folderLayout.levels.place",
  group: "settings.library.folderLayout.levels.group",
  order: "settings.library.folderLayout.levels.order",
  family: "settings.library.folderLayout.levels.family",
  genus: "settings.library.folderLayout.levels.genus",
  species: "settings.library.folderLayout.levels.species",
};

export const PRESET_LABEL: Record<FolderLayoutPreset | "custom", string> = {
  species: "settings.library.folderLayout.presets.species",
  taxonomy: "settings.library.folderLayout.presets.taxonomy",
  year: "settings.library.folderLayout.presets.year",
  date: "settings.library.folderLayout.presets.date",
  trip: "settings.library.folderLayout.presets.trip",
  location: "settings.library.folderLayout.presets.location",
  custom: "settings.library.folderLayout.presets.custom",
};

export const KIND_LABEL: Record<FilingKind, string> = {
  edit: "filing.kinds.edit",
  raw: "filing.kinds.raw",
  cameraJpeg: "filing.kinds.cameraJpeg",
  video: "filing.kinds.video",
  audio: "filing.kinds.audio",
};

export const KIND_HINT: Record<FilingKind, string> = {
  edit: "filing.kindHints.edit",
  raw: "filing.kindHints.raw",
  cameraJpeg: "filing.kindHints.cameraJpeg",
  video: "filing.kindHints.video",
  audio: "filing.kindHints.audio",
};

export const DETECTED_KIND_LABEL: Record<DetectedKind["kind"], string> = {
  raw: "filing.detectedKinds.raw",
  edit: "filing.detectedKinds.edit",
  video: "filing.detectedKinds.video",
};

const DATE_WORDS = new Set(["year", "month", "day", "date", "dateLabel"]);

/** "date", "group and species": what a detected layout files by, in words. */
export function levelWords(levels: string[], t: TFunction): string[] {
  const words = levels
    .filter((l) => !l.startsWith("fixed:"))
    .map((l) => (l === "dateLabel" ? "date" : l === "named" ? "place" : l));
  // Year, month and day folders down to a date read as "by date".
  const dated = words.some((w) => w === "date" || w === "day");
  const plain = words.filter((w) => !(dated && DATE_WORDS.has(w)));
  const out = dated ? ["date", ...plain] : plain;
  return [...new Set(out)].map((w) => (LEVEL_WORD[w] ? t(LEVEL_WORD[w]) : w));
}

const segments = (p: string) => p.split(/[\\/]+/).filter((s) => s && s !== ".");

/** Where a rule files, as path segments the user recognises: "Library", its drives' names
 *  ("External SSD or Backup" filled in turn, "External SSD and Backup" for a copy on each) and
 *  folders, or the end of a folder on this computer. */
export function whereSegments(rule: FilingRule, volumes: StorageVolume[], t: TFunction, locale = "en"): string[] {
  if (rule.volumeIds.length > 0) {
    const labels = rule.volumeIds.map(
      (id) => volumes.find((v) => v.id === id)?.label ?? t("filing.where.unknownDrive"),
    );
    const drives = new Intl.ListFormat(locale, {
      type: rule.multiDrive === "mirror" ? "conjunction" : "disjunction",
    }).format(labels);
    return [drives, ...(rule.folder ? segments(rule.folder) : [t("filing.where.liferOriginals")])];
  }
  if (rule.folder) return segments(rule.folder).slice(-2);
  return [t("filing.where.library")];
}

/** A level's name in the custom layout list, for fixed and dated folders too. */
export function levelLabel(level: string, t: TFunction): string {
  if (level.startsWith("fixed:")) return t("filing.levels.fixed", { name: level.slice(6) });
  if (level.startsWith("date:"))
    return t("filing.levels.datePattern", { example: formatDatePattern(level.slice(5), "2025-06-14") });
  if (level.startsWith("dateLabel:"))
    return t("filing.levels.dateLabelPattern", { example: formatDatePattern(level.slice(10), "2025-06-14") });
  const key = LEVEL_LABEL[level as FolderLevel];
  return key ? t(key) : level;
}

export const FILING_KIND_ORDER: FilingKind[] = ["edit", "raw", "cameraJpeg", "video", "audio"];

/** The desktop's folder dialog, or "browse" where there's none (the in-app folder browser); null
 *  when cancelled. */
export async function chooseFolder(): Promise<string | null> {
  const native = await pickFolderNative();
  return native === undefined ? BROWSE : native;
}
export const BROWSE = "\u0000browse";
