import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import { errorMessage } from "../lib/errorMessage";
import { useConfirm } from "./useConfirm";

/** Starts the iNaturalist sign-in in the system browser, shared by Settings and the iNaturalist
 *  page. Sign-in finishes on iNaturalist's site; useInatStatus notices on focus. */
export function useInatConnect() {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);

  async function connect() {
    setError(null);
    setBusy(true);
    try {
      let reply = await api.post<{ authorizeUrl?: string; needsTrust?: boolean; address?: string }>(
        "/inaturalist/connect",
      );
      // A web address Lifer hasn't used for this before: say where iNaturalist's reply goes, once.
      if (reply.needsTrust && reply.address) {
        const ok = await confirm({
          title: t("settings.integrations.trustTitle"),
          message: t("settings.integrations.trustMessage", { address: reply.address }),
          confirmLabel: t("settings.integrations.trustConfirm"),
        });
        if (!ok) return;
        await api.post("/inaturalist/trust", { address: reply.address });
        reply = await api.post("/inaturalist/connect");
      }
      const authorizeUrl = reply.authorizeUrl;
      if (!authorizeUrl) throw new Error(t("settings.integrations.connectFailed"));
      // window.open in the desktop shell goes through a plugin this app isn't granted; the opener plugin is.
      if (window.liferSetup) {
        const { openUrl } = await import("@tauri-apps/plugin-opener");
        await openUrl(authorizeUrl);
      } else {
        // eslint-disable-next-line no-restricted-syntax -- baseline, migrate to openExternal() or a shared link component
        window.open(authorizeUrl, "_blank", "noopener");
      }
      setWaiting(true);
    } catch (err) {
      setError(errorMessage(err, t("settings.integrations.connectFailed")));
    } finally {
      setBusy(false);
    }
  }

  return { connect, busy, waiting, setWaiting, error };
}
