// The form that links an Immich server: its address and an API key. Used by Settings > Integrations
// and by Publish when a destination needs the link.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import Button from "../../components/Button";
import FormMessage from "../../components/FormMessage";
import PasswordInput from "../../components/PasswordInput";
import TextField from "../../components/TextField";
import { errorMessage } from "../../lib/errorMessage";
import { SettingRow } from "./shared";

export default function ImmichLinkForm({ onLinked, description }: { onLinked: () => void; description?: string }) {
  const { t } = useTranslation();
  const [serverUrl, setServerUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function link() {
    setBusy(true);
    setError(null);
    try {
      await api.post("/immich/link", { serverUrl, apiKey });
      onLinked();
    } catch (err) {
      setError(errorMessage(err, t("settings.immich.linkFailed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingRow
      label={t("settings.immich.server")}
      description={description ?? t("settings.immich.linkDescription")}
      control={
        <Button size="sm" onClick={() => void link()} loading={busy} disabled={!serverUrl.trim() || !apiKey.trim()}>
          {t("settings.immich.link")}
        </Button>
      }
    >
      <TextField
        aria-label={t("settings.immich.addressLabel")}
        placeholder={t("settings.immich.addressPlaceholder")}
        value={serverUrl}
        onChange={(e) => setServerUrl(e.target.value)}
        type="url"
        autoComplete="url"
        className="w-full"
      />
      <PasswordInput
        ariaLabel={t("settings.immich.keyLabel")}
        placeholder={t("settings.immich.keyLabel")}
        value={apiKey}
        onChange={setApiKey}
        autoComplete="off"
        className="w-full"
      />
      <p className="text-footnote text-muted">{t("settings.immich.keyHelp")}</p>
      <FormMessage error={error} />
    </SettingRow>
  );
}
