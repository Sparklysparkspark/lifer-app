// Vehicles mode: the kinds of vehicle, the presets behind the default grouping, and the facet keys
// a vehicle photo's tags use ("Event|Le Mans 2026"). The kinds and presets match the CHECKs in
// migration 260.
export const VEHICLE_KINDS = ["car", "aircraft", "boat", "train"] as const;
export type VehicleKind = (typeof VEHICLE_KINDS)[number];

export const VEHICLE_PRESETS = [
  "spotter",
  "motorsport",
  "carShow",
  "planeSpotter",
  "shipSpotter",
  "trainSpotter",
  "video",
] as const;
export type VehiclePreset = (typeof VEHICLE_PRESETS)[number];

// The keys agreed with culling apps (docs/plans/sports-mode.md). For a vehicle `Player` is a driver and
// `Car` a race number; `Number` is a jersey number.
export const CONTRACT_FACETS = ["Event", "Team", "Player", "Number", "Car", "Make", "Model", "Class"] as const;
// Vehicles' own keys.
export const VEHICLE_FACETS = [
  "Registration",
  "Fleet number",
  "Operator",
  "Livery",
  "Corner",
  "Shot",
  "Vessel name",
] as const;
// Older spellings still read from file keywords.
export const LEGACY_FACETS: Readonly<Record<string, (typeof CONTRACT_FACETS)[number]>> = {
  "Car number": "Car",
  Driver: "Player",
};
