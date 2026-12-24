import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import Button from "../../components/Button";
import FormMessage from "../../components/FormMessage";
import { useToast } from "../../hooks/useToast";
import { errorMessage } from "../../lib/errorMessage";
import { downloadFile } from "../../lib/downloadFile";
import { useInatStatus, useRefreshInatStatus, type InatStatus } from "../../hooks/useInatStatus";
import { useInatConnect } from "../../hooks/useInatConnect";
import ConnectedAppsSettings from "./ConnectedAppsSettings";
import ImmichSettings from "./ImmichSettings";
import { appBuild } from "../../lib/appBuild";
import { useModes } from "../../hooks/useModes";
import PhonesSettings from "./PhonesSettings";
import Modal from "../../components/Modal";
import { formatDate } from "../../lib/format";
import { SettingLinkRow, SettingRow, SettingsGroup } from "./shared";

// iNaturalist linking stays hidden until the API has a client ID, since Connect would only 501 without one.
// Status comes from the shared cache, so this row, the sidebar and the iNaturalist page always agree.
export default function IntegrationsSettings() {
  const { t } = useTranslation();
  const status = useInatStatus();
  const available = !!status?.available;
  const wildlife = useModes().includes("wildlife");

  return (
    <>
      {available && status && (
        <SettingsGroup title="iNaturalist">
          <InaturalistRow status={status} />
        </SettingsGroup>
      )}
      <ImmichSettings />
      <SettingsGroup title={t("settings.integrations.assistantTitle")}>
        <AssistantSetup />
        <SettingLinkRow
          to="/settings/api-keys"
          label={t("settings.account.apiKeys")}
          description={t("settings.account.apiKeysDescription")}
        />
      </SettingsGroup>
      {(appBuild() !== "beaver" || wildlife) && <PhonesSettings />}
      <ConnectedAppsSettings />
    </>
  );
}

interface AssistantInfo {
  available: boolean;
  download: boolean;
  command: string | null;
  script: string | null;
  url: string | null;
}

/** One click makes the assistant's key (replacing an earlier one) and shows the config. The desktop
 *  app ships the assistant server, so the real paths are filled in; a server's owner downloads the
 *  file to their own computer, where the assistant runs. */
function AssistantSetup() {
  const { t } = useTranslation();
  const toast = useToast();
  const [info, setInfo] = useState<AssistantInfo | null>(null);
  const [config, setConfig] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    api
      .get("/assistant/setup")
      .then(setInfo)
      .catch(() => setInfo(null));
  }, []);

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("settings.integrations.assistantCopied"));
    } catch {
      toast.error(t("settings.integrations.assistantCopyFailed"));
    }
  }

  async function setUp() {
    if (!info) return;
    setBusy(true);
    try {
      const { token } = await api.post("/assistant/key", {
        name: t("settings.integrations.assistantKeyName", { date: formatDate(new Date(), "medium") }),
      });
      setConfig(
        JSON.stringify(
          {
            mcpServers: {
              lifer: {
                command: info.command ?? "node",
                args: [info.script ?? t("settings.integrations.assistantPathPlaceholder")],
                env: { LIFER_URL: info.url ?? window.location.origin, LIFER_API_KEY: token },
              },
            },
          },
          null,
          2,
        ),
      );
    } catch (err) {
      toast.error(errorMessage(err, t("settings.integrations.assistantKeyFailed")));
    } finally {
      setBusy(false);
    }
  }

  async function download() {
    setDownloading(true);
    try {
      await downloadFile("/api/assistant/script", "lifer-mcp.mjs");
    } catch {
      toast.error(t("settings.integrations.assistantDownloadFailed"));
    } finally {
      setDownloading(false);
    }
  }

  // Hidden where there's nothing to set up with: a server run from source without a build.
  if (!info?.available && !info?.download) return null;
  const server = !info.available;
  return (
    <>
      <SettingRow
        label={t("settings.integrations.assistantLabel")}
        description={t("settings.integrations.assistantDescription")}
        control={
          <Button variant="secondary" size="sm" onClick={() => void setUp()} loading={busy}>
            {t("settings.integrations.assistantSetUp")}
          </Button>
        }
      />
      <Modal
        open={config !== null}
        onClose={() => setConfig(null)}
        title={t("settings.integrations.assistantModalTitle")}
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setConfig(null)}>
              {t("common.done")}
            </Button>
            <Button size="sm" onClick={() => void copy(config ?? "")}>
              {t("settings.integrations.assistantCopy")}
            </Button>
          </>
        }
      >
        <div className="space-y-item">
          <ol className="list-decimal space-y-1 pl-5 text-callout text-ink">
            {server && (
              <li>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>{t("settings.integrations.assistantStepDownload")}</span>
                  <Button variant="secondary" size="sm" onClick={() => void download()} loading={downloading}>
                    {t("settings.integrations.assistantDownload")}
                  </Button>
                </div>
              </li>
            )}
            <li>{t("settings.integrations.assistantStep1")}</li>
            <li>
              {server
                ? t("settings.integrations.assistantStep2Server", {
                    path: t("settings.integrations.assistantPathPlaceholder"),
                  })
                : t("settings.integrations.assistantStep2")}
            </li>
            <li>{t("settings.integrations.assistantStep3")}</li>
          </ol>
          <pre className="max-h-64 overflow-auto rounded-control bg-surface-muted p-2 text-footnote text-ink">
            {config}
          </pre>
          <p className="text-footnote text-muted">{t("settings.integrations.assistantKeyNote")}</p>
          {server && <p className="text-footnote text-muted">{t("settings.integrations.assistantNodeNote")}</p>}
        </div>
      </Modal>
    </>
  );
}

function InaturalistRow({ status }: { status: InatStatus }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [disconnecting, setDisconnecting] = useState(false);
  // Sign-in continues on iNaturalist's site; the focus re-check flips the row once it's done.
  const { connect, busy, waiting, cancel, setWaiting, error } = useInatConnect();
  const navigate = useNavigate();
  const refreshStatus = useRefreshInatStatus();

  async function disconnect() {
    setDisconnecting(true);
    try {
      await api.post("/inaturalist/disconnect");
      setWaiting(false);
      refreshStatus();
    } catch (err) {
      toast.error(errorMessage(err, t("settings.integrations.disconnectFailed")));
    } finally {
      setDisconnecting(false);
    }
  }

  return (
    <SettingRow
      label={t("settings.integrations.inatAccount")}
      description={
        waiting && (!status.connected || status.signInLost)
          ? t("settings.integrations.finishSignIn")
          : status.signInLost
            ? t("settings.integrations.signInAgain")
            : status.connected
              ? t("settings.integrations.connectedAs", { username: status.username })
              : t("settings.integrations.linkDescription")
      }
      control={
        <div className="flex items-center gap-2">
          {waiting && (
            <Button variant="secondary" size="sm" onClick={cancel}>
              {t("common.cancel")}
            </Button>
          )}
          {status.connected && !status.signInLost && (
            <Button variant="secondary" size="sm" onClick={() => navigate("/inaturalist")}>
              {t("settings.integrations.openInat")}
            </Button>
          )}
          {(!status.connected || status.signInLost) && (
            <Button
              variant={status.signInLost ? "primary" : "secondary"}
              size="sm"
              onClick={() => void connect()}
              loading={busy}
            >
              {t("settings.integrations.connect")}
            </Button>
          )}
          {status.connected && (
            <Button variant="secondary" size="sm" onClick={disconnect} loading={disconnecting}>
              {t("settings.integrations.disconnect")}
            </Button>
          )}
        </div>
      }
    >
      {error && <FormMessage error={error} />}
    </SettingRow>
  );
}
