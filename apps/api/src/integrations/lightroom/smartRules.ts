// Lightroom smart collection rules to a Lifer smart album's Gallery filters, where they map.
// Lifer's filters are all ANDed, so only a collection whose rules all must match can be taken.
import type { LuaValue } from "./luaTable.js";
import { appName } from "../../lib/appBuild.js";

export interface MappedRules {
  version: 2;
  query: { ratingMin?: string; ratingMax?: string; unrated?: "1"; dateFrom?: string; dateTo?: string; tag?: string[] };
}

type Obj = { [key: string]: LuaValue };
const isObj = (v: LuaValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const asList = (v: LuaValue | undefined): LuaValue[] => {
  if (Array.isArray(v)) return v;
  return isObj(v)
    ? Object.keys(v)
        .filter((k) => /^\d+$/.test(k))
        .sort((a, b) => Number(a) - Number(b))
        .map((k) => v[k])
    : [];
};
const day = (v: LuaValue) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

/** The rules as Lifer filters, or why they can't be (and the collection is reported, not guessed at). */
export function mapSmartRules(parsed: LuaValue): { rules: MappedRules } | { reason: string } {
  if (!isObj(parsed)) return { reason: `The rules are in a form ${appName()} doesn't read` };
  if (parsed.combine !== undefined && parsed.combine !== "intersect")
    return { reason: `It matches photos that meet any one rule; ${appName()}'s filters need all of them` };
  const query: MappedRules["query"] = {};
  // Lightroom lists the rules in the table itself, beside `combine`.
  const rules = asList(parsed.rules ?? parsed);
  if (rules.length === 0) return { reason: "It has no rules" };
  // Lightroom stores unrated as 0 stars; the rating rules narrow this whole-star range.
  let lo = 0;
  let hi = 5;
  let rated = false;
  for (const rule of rules) {
    if (!isObj(rule)) return { reason: `A rule is in a form ${appName()} doesn't read` };
    const { criteria, operation, value } = rule;
    if (criteria === "rating" && typeof value === "number") {
      rated = true;
      if (operation === ">=") lo = Math.max(lo, Math.ceil(value));
      else if (operation === ">") lo = Math.max(lo, Math.floor(value) + 1);
      else if (operation === "<=") hi = Math.min(hi, Math.floor(value));
      else if (operation === "<") hi = Math.min(hi, Math.ceil(value) - 1);
      else if (operation === "==") {
        lo = Math.max(lo, Math.round(value));
        hi = Math.min(hi, Math.round(value));
      } else return { reason: `Rating rule "${String(operation)}" has no ${appName()} match` };
    } else if (criteria === "captureTime") {
      const from = day(value);
      const to = day(rule.value2 ?? null);
      if (operation === ">" || operation === ">=" || operation === "after") {
        if (!from) return { reason: `A date rule has a date ${appName()} can't read` };
        query.dateFrom = from;
      } else if (operation === "<" || operation === "<=" || operation === "before") {
        if (!from) return { reason: `A date rule has a date ${appName()} can't read` };
        query.dateTo = from;
      } else if (operation === "in" && from && to) {
        query.dateFrom = from;
        query.dateTo = to;
      } else return { reason: `A date rule has no ${appName()} match` };
    } else if (
      criteria === "keywords" &&
      typeof value === "string" &&
      value.trim() &&
      // Only "is": Lightroom's "contains" matches part of a keyword, and Lifer's tag filter the whole tag.
      operation === "=="
    ) {
      // Several tag values would be read as "any of", not "all of", so only one is taken.
      if (query.tag)
        return { reason: `It needs several keywords at once, which ${appName()}'s tag filter can't express` };
      query.tag = [value.trim()];
    } else return { reason: `The "${String(criteria)}" rule has no ${appName()} match` };
  }
  if (rated) {
    if (lo > hi) return { reason: "Its rating rules match no photo" };
    if (hi <= 0) query.unrated = "1";
    else if (lo <= 0 && hi < 5)
      return { reason: `It mixes unrated and rated photos, which ${appName()}'s rating filter can't express` };
    else {
      if (lo >= 1) query.ratingMin = String(lo);
      if (hi < 5) query.ratingMax = String(hi);
    }
  }
  return { rules: { version: 2, query } };
}
