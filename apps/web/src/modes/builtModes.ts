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
  general: { name: "library.modes.general", settings: "settings.modes.general", firstRun: "onboarding.modes.general" },
} as const;

export const modeText = (mode: string) => MODE_TEXT[mode as keyof typeof MODE_TEXT];
