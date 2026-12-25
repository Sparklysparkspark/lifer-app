import type { VehicleKind, VehiclePreset } from "@lifer/shared";

// The words for each mode a build can list: its name, the line in Settings > Modes and the first-run card.
export const MODE_TEXT = {
  wildlife: {
    name: "library.modes.wildlife",
    settings: "settings.modes.wildlife",
    firstRun: "onboarding.modes.wildlife",
  },
  vehicles: {
    name: "library.modes.vehicles",
    settings: "settings.modes.vehicles",
    firstRun: "onboarding.modes.vehicles",
  },
  sports: {
    name: "library.modes.sports",
    settings: "settings.modes.sports",
    firstRun: "onboarding.modes.sports",
  },
  general: { name: "library.modes.general", settings: "settings.modes.general", firstRun: "onboarding.modes.general" },
} as const;

export const modeText = (mode: string) => MODE_TEXT[mode as keyof typeof MODE_TEXT];

// Vehicles' kinds and presets, as literal keys so the i18n check sees each one used.
export const VEHICLE_KIND_NAMES: Record<VehicleKind, string> = {
  car: "settings.vehicles.kindNames.car",
  aircraft: "settings.vehicles.kindNames.aircraft",
  boat: "settings.vehicles.kindNames.boat",
  train: "settings.vehicles.kindNames.train",
};

export const VEHICLE_PRESET_TEXT: Record<VehiclePreset, { name: string; line: string }> = {
  spotter: { name: "settings.vehicles.presets.spotter", line: "settings.vehicles.presetLines.spotter" },
  motorsport: { name: "settings.vehicles.presets.motorsport", line: "settings.vehicles.presetLines.motorsport" },
  carShow: { name: "settings.vehicles.presets.carShow", line: "settings.vehicles.presetLines.carShow" },
  planeSpotter: { name: "settings.vehicles.presets.planeSpotter", line: "settings.vehicles.presetLines.planeSpotter" },
  shipSpotter: { name: "settings.vehicles.presets.shipSpotter", line: "settings.vehicles.presetLines.shipSpotter" },
  trainSpotter: { name: "settings.vehicles.presets.trainSpotter", line: "settings.vehicles.presetLines.trainSpotter" },
  video: { name: "settings.vehicles.presets.video", line: "settings.vehicles.presetLines.video" },
};
