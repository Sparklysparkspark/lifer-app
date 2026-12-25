// Facet tags (`Team|Lions`, `Player|Sam Lee`): the fixed English keys other apps tag with. Stored in
// captures_all.tags as `Facet|Value`, so they reach XMP as hierarchical keywords like any tag.
export const FACET_KEYS = ["Event", "Team", "Player", "Number", "Car", "Make", "Model", "Class"] as const;
export type FacetKey = (typeof FACET_KEYS)[number];

export const FACET_VALUE_MAX = 200;

export const facetTag = (facet: FacetKey, value: string) => `${facet}|${value}`;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Why a facet value can't be used (after trimming), or null when it's fine. */
export function facetValueProblem(value: string): string | null {
  const v = value.trim();
  if (v.length < 1 || v.length > FACET_VALUE_MAX) return `a value is 1 to ${FACET_VALUE_MAX} characters`;
  if (v.includes("|")) return "a value can't contain |";
  if (CONTROL.test(v)) return "a value can't contain control characters";
  return null;
}

/** The facet and value of a `Facet|Value` tag, or null for a plain tag. */
export function parseFacetTag(tag: string): { facet: FacetKey; value: string } | null {
  const bar = tag.indexOf("|");
  if (bar < 0) return null;
  const facet = tag.slice(0, bar) as FacetKey;
  const value = tag.slice(bar + 1);
  return FACET_KEYS.includes(facet) && facetValueProblem(value) === null && value === value.trim()
    ? { facet, value }
    : null;
}
