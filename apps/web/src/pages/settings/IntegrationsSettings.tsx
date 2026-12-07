import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Trans, useTranslation } from "react-i18next";
import { api } from "../../api/client";
import Button from "../../components/Button";
import FormMessage from "../../components/FormMessage";
import { useToast } from "../../hooks/useToast";
import { errorMessage } from "../../lib/errorMessage";
import { useInatStatus, useRefreshInatStatus, type InatStatus } from "../../hooks/useInatStatus";
import { useInatConnect } from "../../hooks/useInatConnect";
import ConnectedAppsSettings from "./ConnectedAppsSettings";
import ImmichSettings from "./ImmichSettings";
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
      <PhonesSettings />
      <ConnectedAppsSettings />
    </>
  );
}

// For a server: the assistant runs on the owner's own computer. The same config works in Claude Desktop and other assistants that read an "mcpServers" block.
// The key is never filled in: the person makes one on the API keys page and pastes it.
function ManualAssistantSetup() {
  const { t } = useTranslation();
  const toast = useToast();
  const snippet = JSON.stringify(
    {
      mcpServers: {
        lifer: {
          command: "node",
          args: [t("settings.integrations.assistantPathPlaceholder")],
          env: { LIFER_URL: window.location.origin, LIFER_API_KEY: t("settings.integrations.assistantKeyPlaceholder") },
        },
      },
    },
    null,
    2,
  );

  async function copy() {
    try {
      await navigator.clipboard.writeText(snippet);
      toast.success(t("settings.integrations.assistantCopied"));
    } catch {
      toast.error(t("settings.integrations.assistantCopyFailed"));
    }
  }

  return (
    <SettingRow
      label={t("settings.integrations.assistantLabel")}
      description={
        <Trans
          i18nKey="settings.integrations.assistantDescription"
          components={{ a: <Link to="/settings/api-keys" className="text-accent hover:underline" /> }}
        />
      }
      control={
        <Button variant="secondary" size="sm" onClick={() => void copy()}>
          {t("settings.integrations.assistantCopy")}
        </Button>
      }
    >
      <pre className="overflow-x-auto rounded-control bg-surface-muted p-2 text-footnote text-ink">{snippet}</pre>
    </SettingRow>
  );
}

const ASSISTANT_SCOPES = [
  "gallery.read",
  "species.read",
  "stats.read",
  "trips.read",
  "album.read",
  "album.write",
  "collection.read",
] as const;

interface AssistantInfo {
  available: boolean;
  command: string | null;
  script: string | null;
  url: string | null;
}

/** On the desktop app the assistant server ships with Lifer, so setup is one click: make a key and
 *  show the config with the real paths filled in. A server's owner runs the assistant on their own
 *  computer, so they get the manual snippet. */
function AssistantSetup() {
  const { t } = useTranslation();
  const toast = useToast();
  const [info, setInfo] = useState<AssistantInfo | null>(null);
  const [config, setConfig] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
    if (!info?.command || !info.script || !info.url) return;
    setBusy(true);
    try {
      const key = await api.post("/api-keys", {
        name: t("settings.integrations.assistantKeyName", { date: formatDate(new Date(), "medium") }),
        permissions: [...ASSISTANT_SCOPES],
      });
      setConfig(
        JSON.stringify(
          {
            mcpServers: {
              lifer: {
                command: info.command,
                args: [info.script],
                env: { LIFER_URL: info.url, LIFER_API_KEY: key.token },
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

  if (!info?.available) return <ManualAssistantSetup />;
  return (
    <>
      <SettingRow
        label={t("settings.integrations.assistantLabel")}
        description={t("settings.integrations.assistantDescriptionDesktop")}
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
            <li>{t("settings.integrations.assistantStep1")}</li>
            <li>{t("settings.integrations.assistantStep2")}</li>
            <li>{t("settings.integrations.assistantStep3")}</li>
          </ol>
          <pre className="max-h-64 overflow-auto rounded-control bg-surface-muted p-2 text-footnote text-ink">
            {config}
          </pre>
          <p className="text-footnote text-muted">{t("settings.integrations.assistantKeyNote")}</p>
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
