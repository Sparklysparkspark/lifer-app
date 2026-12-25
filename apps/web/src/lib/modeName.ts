import type { Mode } from "@lifer/shared";
import type { TFunction } from "i18next";

/** A mode's name, as literal keys so the i18n check sees them. */
export const modeName = (t: TFunction, mode: Mode): string =>
  ({
    wildlife: t("library.modes.wildlife"),
    vehicles: t("library.modes.vehicles"),
    general: t("library.modes.general"),
    sports: t("library.modes.sports"),
  })[mode];
