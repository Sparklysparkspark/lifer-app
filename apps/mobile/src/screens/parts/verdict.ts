import type { SpeciesRow } from "../../store/marks";

/** What a species means for this person: a lifer, or one they already have. */
export function verdictKey(row: Pick<SpeciesRow, "status" | "photos">): string {
  if (row.status === "none") return "identify.verdictNew";
  return row.status === "seen" ? "identify.verdictSeen" : "identify.verdictPhotographed";
}

/** The short verdict for a row ("Seen, no photo yet"). */
export function verdictShort(row: Pick<SpeciesRow, "status" | "photos">): string {
  if (row.status === "none") return "identify.shortNew";
  return row.status === "seen" ? "identify.shortSeen" : "identify.shortPhotographed";
}
