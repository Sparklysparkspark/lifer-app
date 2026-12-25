import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import LightroomFolders from "../../components/LightroomFolders";
import LightroomPluginRow from "../../components/LightroomPluginRow";
import Button from "../../components/Button";
import { docsUrl } from "../../lib/docs";
import { openExternal } from "../../lib/openExternal";
import { platform } from "../../lib/platform";
import LightroomSyncSettings from "./LightroomSyncSettings";
import { SettingRow, SettingsGroup } from "./shared";

const GUIDE = "/guides/other-apps-and-keywords";

/** Settings > Integrations: the apps that read the keywords Lifer writes, each with a one-line
 *  how-to and its section of the guide. Help, not promotion, so "Show suggested apps" leaves it be;
 *  Apple Photos is Mac only. */
export default function WorksWithApps() {
  const { t } = useTranslation();
  const apps = [
    { id: "lightroom-classic", name: t("worksWith.lightroom.name"), how: t("worksWith.lightroom.how") },
    ...(platform === "mac"
      ? [{ id: "apple-photos", name: t("worksWith.photos.name"), how: t("worksWith.photos.how") }]
      : []),
    { id: "folders", name: t("worksWith.folders.name"), how: t("worksWith.folders.how") },
    { id: "adobe-bridge", name: t("worksWith.bridge.name"), how: t("worksWith.bridge.how") },
    { id: "adobe-photoshop", name: t("worksWith.photoshop.name"), how: t("worksWith.photoshop.how") },
    { id: "dxo-photolab", name: t("worksWith.dxo.name"), how: t("worksWith.dxo.how") },
    { id: "peakto", name: t("worksWith.peakto.name"), how: t("worksWith.peakto.how") },
  ];
  return (
    <SettingsGroup title={t("worksWith.title")}>
      {apps.map((a) => (
        <Fragment key={a.id}>
          <SettingRow
            label={a.name}
            description={a.how}
            control={
              <Button
                variant="link"
                size="sm"
                aria-label={t("worksWith.guideLabel", { name: a.name })}
                onClick={() => openExternal(docsUrl(`${GUIDE}#${a.id}`))}
              >
                {t("worksWith.guide")}
              </Button>
            }
          />
          {a.id === "lightroom-classic" && (
            <>
              <LightroomPluginRow />
              <LightroomFolders row />
              <LightroomSyncSettings />
            </>
          )}
        </Fragment>
      ))}
    </SettingsGroup>
  );
}
