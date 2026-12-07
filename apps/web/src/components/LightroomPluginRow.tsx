import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, type ApiResponse } from "../api/client";
import { useDeploymentMode } from "../hooks/useDeploymentMode";
import { errorMessage } from "../lib/errorMessage";
import { ignore } from "../lib/ignore";
import { SettingRow, SettingsGroup } from "../pages/settings/shared";
import Button from "./Button";
import FormMessage from "./FormMessage";

type PluginState = ApiResponse<"/lightroom/plugin">;

/** Installs or updates the Lightroom Classic plugin, as a settings row (in its own group when
 *  `group` titles one). Nothing shows where it can't apply: a server, Linux, or no Lightroom Classic. */
export default function LightroomPluginRow({ group }: { group?: string }) {
  const { t } = useTranslation();
  const desktop = useDeploymentMode() === "desktop";
  const [state, setState] = useState<PluginState | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (desktop) api.get("/lightroom/plugin").then(setState, ignore("Couldn't check the Lightroom plugin"));
  }, [desktop]);
  if (!state?.available) return null;

  async function install() {
    setBusy(true);
    setError(null);
    try {
      await api.post("/lightroom/plugin");
      setDone(true);
    } catch (err) {
      setError(errorMessage(err, t("lightroom.plugin.failed")));
    } finally {
      setBusy(false);
    }
  }

  const current = state.installed === "current" && !done;
  const row = (
    <SettingRow
      label={t("lightroom.plugin.label")}
      description={done ? undefined : t(current ? "lightroom.plugin.installed" : "lightroom.plugin.description")}
      control={
        !current &&
        !done && (
          <Button variant="secondary" size="sm" loading={busy} onClick={() => void install()}>
            {t(state.installed === "older" ? "lightroom.plugin.update" : "lightroom.plugin.install")}
          </Button>
        )
      }
    >
      {done && <FormMessage success={t("lightroom.plugin.done")} />}
      <FormMessage error={error} />
    </SettingRow>
  );
  return group ? <SettingsGroup title={group}>{row}</SettingsGroup> : row;
}
