import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "../../components/Button";
import { ReadMyFolders } from "../../components/FilingSummary";
import { chooseFolder } from "../../lib/filingRules";
import { api } from "../../api/client";
import { appBuild } from "../../lib/appBuild";
import { useServerInfo } from "../../hooks/useDeploymentMode";
import LibraryReimportSection from "./LibraryReimportSection";
import BringInWorkGroup from "./BringInWorkGroup";
import WatchedFoldersGroup from "./WatchedFoldersGroup";
import ReorganizeRow from "./ReorganizeRow";
import { SettingLinkRow, SettingRow, SettingsGroup } from "./shared";
import FolderPath from "../../components/FolderPath";
import { FileNameRow } from "./MetadataSettings";
import WhereFilesGo from "./WhereFilesGo";
import BringOverGroup from "./BringOverGroup";

export default function LibrarySettings() {
  const { t } = useTranslation();
  return (
    <>
      <SettingsGroup title={t("settings.groups.library")}>
        <LibraryLocationRow />
        <OtherModesRow />
        <FileNameRow />
      </SettingsGroup>
      <LibraryFilingGroup />
      <LibraryPagesGroup />
      <WatchedFoldersGroup />
      <BringInWorkGroup />
      <LibraryReimportSection />
      <BringOverGroup />
    </>
  );
}

const LIBRARY_PAGES = [
  { to: "/archived", labelKey: "settings.library.pages.archived" },
  { to: "/hidden-species", labelKey: "settings.library.pages.hidden" },
  { to: "/trash", labelKey: "settings.library.pages.trash" },
  { to: "/tags", labelKey: "settings.library.pages.tags" },
  { to: "/places", labelKey: "settings.library.pages.places" },
  { to: "/portfolio", labelKey: "settings.library.pages.portfolio" },
];

function LibraryLocationRow() {
  const { t } = useTranslation();
  const dataDir = useServerInfo()?.dataDir;
  if (!dataDir) return null;
  return <SettingRow label={t("settings.library.location")} description={<FolderPath path={dataDir} />} />;
}

// Photos from modes this app doesn't show are kept; says where they are. Nothing for a Wildlife-only library.
// Lifer only: Beaver opens every mode itself, so pointing at Beaver there makes no sense.
export function OtherModesRow() {
  const { t } = useTranslation();
  const [count, setCount] = useState(0);
  const lifer = appBuild() === "lifer";
  useEffect(() => {
    if (!lifer) return;
    api
      .get("/settings/library-state")
      .then((s) => setCount(s.otherModes))
      .catch(() => setCount(0));
  }, [lifer]);
  if (!lifer || count <= 0) return null;
  return <SettingRow label={t("settings.library.otherModes", { count })} />;
}

function LibraryPagesGroup() {
  const { t } = useTranslation();
  return (
    <SettingsGroup title={t("settings.library.manage")}>
      {LIBRARY_PAGES.map((p) => (
        <SettingLinkRow key={p.to} to={p.to} label={t(p.labelKey)} />
      ))}
    </SettingsGroup>
  );
}

function LibraryFilingGroup() {
  const { t } = useTranslation();
  // The first folder picked, while reading.
  const [reading, setReading] = useState<string | null>(null);
  return (
    <SettingsGroup title={t("filing.title")}>
      <WhereFilesGo />
      <SettingRow
        label={t("filing.readExisting.label")}
        description={t("filing.readExisting.description")}
        control={
          !reading && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void chooseFolder().then((first) => first && setReading(first))}
            >
              {t("filing.readExisting.choose")}
            </Button>
          )
        }
      >
        {reading && <ReadMyFolders first={reading} onChoose={() => setReading(null)} />}
      </SettingRow>
      <ReorganizeRow
        description={t("settings.library.reorganizeDescription")}
        confirmMessage={t("settings.library.reorganizeConfirm.message")}
      />
    </SettingsGroup>
  );
}
