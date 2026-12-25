import type { ReactNode } from "react";
import i18n from "../../i18n";
import type { DeploymentMode } from "../../hooks/useDeploymentMode";
import type { Mode } from "@lifer/shared";
import { appBuild, publishVisible } from "../../lib/appBuild";
import AccountSettings from "./AccountSettings";
import GeneralSettings from "./GeneralSettings";
import IntegrationsSettings from "./IntegrationsSettings";
import LibrarySettings from "./LibrarySettings";
import MetadataSettings from "./MetadataSettings";
import ModesSettings from "./ModesSettings";
import OfflineDataSettings from "./OfflineDataSettings";
import PublishSettings from "./PublishSettings";
import VehiclesSettings from "./VehiclesSettings";
import ServerSettings from "./ServerSettings";
import SpeciesImportSettings from "./SpeciesImportSettings";
import StorageSettings from "./StorageSettings";

// The one list behind both the sidebar and which tab renders. `mode` is the API's deployment mode
// (null while loading). Account is server-only: the desktop user has no password. `id` is the
// URL segment and never translated; `label` translates each time it's read, in the active language.
interface SettingsGroup {
  id: string;
  readonly label: string;
  visible: (ctx: {
    mode: DeploymentMode | null;
    isTauri: boolean;
    wildlife: boolean;
    modes: readonly Mode[];
  }) => boolean;
  Component: () => ReactNode;
}

export const GROUPS: SettingsGroup[] = [
  {
    id: "general",
    get label() {
      return i18n.t("settings.groups.general");
    },
    visible: () => true,
    Component: GeneralSettings,
  },
  {
    id: "account",
    get label() {
      return i18n.t("settings.groups.account");
    },
    visible: ({ mode }) => mode === "server",
    Component: AccountSettings,
  },
  {
    id: "modes",
    get label() {
      return i18n.t("settings.groups.modes");
    },
    // Beaver always; a server only once an account has a non-Wildlife mode (the API 404s otherwise). Never in Lifer.
    visible: ({ mode, modes }) => appBuild() === "beaver" || (mode === "server" && modes.some((m) => m !== "wildlife")),
    Component: ModesSettings,
  },
  {
    id: "vehicles",
    get label() {
      return i18n.t("settings.groups.vehicles");
    },
    visible: ({ modes }) => modes.includes("vehicles"),
    Component: VehiclesSettings,
  },
  {
    id: "species",
    get label() {
      return i18n.t("settings.groups.species");
    },
    visible: ({ wildlife }) => wildlife,
    Component: SpeciesImportSettings,
  },
  {
    id: "library",
    get label() {
      return i18n.t("settings.groups.library");
    },
    visible: () => true,
    Component: LibrarySettings,
  },
  {
    id: "metadata",
    get label() {
      return i18n.t("settings.groups.metadata");
    },
    visible: () => true,
    Component: MetadataSettings,
  },
  {
    id: "storage",
    get label() {
      return i18n.t("settings.groups.storage");
    },
    visible: () => true,
    Component: StorageSettings,
  },
  {
    id: "server",
    get label() {
      return i18n.t("settings.groups.server");
    },
    visible: ({ mode, isTauri }) => isTauri || mode === "server",
    Component: ServerSettings,
  },
  {
    id: "integrations",
    get label() {
      return i18n.t("settings.groups.integrations");
    },
    visible: () => true,
    Component: IntegrationsSettings,
  },
  {
    id: "publish",
    get label() {
      return i18n.t("settings.groups.publish");
    },
    visible: ({ mode, modes }) => publishVisible(mode, modes),
    Component: PublishSettings,
  },
  {
    id: "offline-data",
    get label() {
      return i18n.t("settings.groups.offlineData");
    },
    visible: ({ wildlife }) => wildlife,
    Component: OfflineDataSettings,
  },
];
