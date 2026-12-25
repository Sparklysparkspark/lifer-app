import { LEGACY_FACETS, type VehicleKind } from "@lifer/shared";
import { api, type ApiResponse } from "../../api/client";
import i18n from "../../i18n";

export type VehiclePhoto = ApiResponse<"/vehicles/photos">["items"][number];
export type Link = VehiclePhoto["subjects"][number];

export const CONFIRM = "confirm" as const;
export const REJECT = "reject" as const;

// The details under a vehicle photo, in the order the vehicles plan lists them per kind. Make and
// Model mirror the catalog link, so they show as the vehicle's own chip instead.
const DETAIL_ORDER: Record<VehicleKind, string[]> = {
  car: ["Livery", "Car", "Team", "Player", "Class", "Registration", "Event", "Corner", "Shot"],
  aircraft: ["Operator", "Livery", "Registration", "Event", "Shot"],
  boat: ["Vessel name", "Operator", "Livery", "Fleet number", "Event", "Shot"],
  train: ["Operator", "Livery", "Fleet number", "Event", "Shot"],
};
const ANY_ORDER = [
  "Operator",
  "Livery",
  "Registration",
  "Fleet number",
  "Vessel name",
  "Car",
  "Team",
  "Player",
  "Class",
  "Event",
  "Corner",
  "Shot",
];

/** The details a photo of `kind` offers, in chip order; every one while the kind isn't known. */
export const detailOrder = (kind: VehicleKind | null | undefined): string[] => (kind ? DETAIL_ORDER[kind] : ANY_ORDER);

/** Facets in chip order for the kind: its own details first, then any other A to Z. */
export function sortFacets<T extends { facet: string }>(facets: T[], kind: VehicleKind | null | undefined): T[] {
  const order = detailOrder(kind);
  const rank = (f: string) => (order.includes(f) ? order.indexOf(f) : order.length);
  return [...facets].sort((a, b) => rank(a.facet) - rank(b.facet) || a.facet.localeCompare(b.facet));
}

/** A facet's name in the user's language; one the user made up stays as typed. */
export function facetLabel(facet: string): string {
  const labels: Record<string, string> = {
    Event: i18n.t("vehicles.facet.event"),
    Team: i18n.t("vehicles.facet.team"),
    Player: i18n.t("vehicles.facet.player"),
    Car: i18n.t("vehicles.facet.car"),
    Make: i18n.t("vehicles.facet.make"),
    Model: i18n.t("vehicles.facet.model"),
    Class: i18n.t("vehicles.facet.class"),
    Registration: i18n.t("vehicles.facet.registration"),
    "Fleet number": i18n.t("vehicles.facet.fleetNumber"),
    Operator: i18n.t("vehicles.facet.operator"),
    Livery: i18n.t("vehicles.facet.livery"),
    Corner: i18n.t("vehicles.facet.corner"),
    Shot: i18n.t("vehicles.facet.shot"),
    "Vessel name": i18n.t("vehicles.facet.vesselName"),
  };
  return labels[facet] ?? facet;
}

export function kindLabel(kind: VehicleKind): string {
  return {
    car: i18n.t("vehicles.kinds.car"),
    aircraft: i18n.t("vehicles.kinds.aircraft"),
    boat: i18n.t("vehicles.kinds.boat"),
    train: i18n.t("vehicles.kinds.train"),
  }[kind];
}

/** "Event|Le Mans" as facet and value, older keys read as today's; null for a plain tag. */
export function splitFacet(tag: string): { facet: string; value: string } | null {
  const at = tag.indexOf("|");
  if (at <= 0 || at >= tag.length - 1) return null;
  const facet = tag.slice(0, at);
  return { facet: LEGACY_FACETS[facet] ?? facet, value: tag.slice(at + 1) };
}

// A picture guess below this is a question ("737?") and waits for a click; folder, keyword and
// app readings name the vehicle outright, so they always count as sure.
export const SURE = 0.6;
export const isSure = (link: Link) => link.source !== "picture" || (link.confidence ?? 0) >= SURE;

/** The suggestion one key accepts: the first sure one (the list comes surest first), as a photo
 *  holds one vehicle. A confirmed chip stays as it is. */
export const acceptable = (subjects: readonly Link[]) =>
  subjects.filter((s) => s.state === "suggested" && isSure(s)).slice(0, 1);

/** Facet chips in the kind's order; Make and Model are left to the vehicle chip when it shows. */
export function detailChips(tags: readonly string[], kind: VehicleKind | null, hasSubject: boolean) {
  const facets = tags.flatMap((tag) => {
    const f = splitFacet(tag);
    return f && !(hasSubject && (f.facet === "Make" || f.facet === "Model")) ? [{ tag, ...f }] : [];
  });
  return sortFacets(facets, kind);
}

/** Confirms a vehicle on photos, which takes back any other confirmed there. Returns its Undo. */
export async function confirmVehicle(captureIds: string[], subjectId: string): Promise<() => Promise<void>> {
  const res = await api.post("/vehicles/photos/subject", { captureIds, subjectId, action: CONFIRM });
  return async () => {
    if (res.confirmed?.length)
      await api.post("/vehicles/photos/subject", { captureIds: res.confirmed, subjectId, action: "reset" });
    for (const r of res.replaced ?? [])
      await api.post("/vehicles/photos/subject", {
        captureIds: r.captureIds,
        subjectId: r.subjectId,
        action: "restore",
      });
  };
}
