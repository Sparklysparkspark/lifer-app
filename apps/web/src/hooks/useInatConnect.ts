import { useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import { errorMessage } from "../lib/errorMessage";
import { ConfirmContext } from "./useConfirm";
import { useInatStatus } from "./useInatStatus";

// The server forgets an unfinished sign-in after 10 minutes (PENDING_CONNECT_TTL_MS), so the
// "finish signing in" hint goes then too.
const WAIT_MS = 10 * 60 * 1000;

/** Starts the iNaturalist sign-in in the system browser, shared by Settings, the iNaturalist
 *  page and the send toast. Sign-in finishes on iNaturalist's site; useInatStatus notices on
 *  focus. `onError` is for callers with nowhere to show `error` (a toast's Sign in). */
export function useInatConnect({ onError }: { onError?: (message: string) => void } = {}) {
  const { t } = useTranslation();
  // Only asked on a click, so screens that merely can send (the send hook) render without it.
  const confirm = useContext(ConfirmContext);
  const status = useInatStatus();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);

  // Signed in, or given up on: the hint goes.
  const signedIn = status?.connected === true && !status.signInLost;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setWaiting(false), WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  async function connect() {
    setError(null);
    setBusy(true);
    try {
      let reply = await api.post<{ authorizeUrl?: string; needsTrust?: boolean; address?: string }>(
        "/inaturalist/connect",
      );
      // A web address Lifer hasn't used for this before: say where iNaturalist's reply goes, once.
      if (reply.needsTrust && reply.address) {
        const ok = await confirm?.({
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
      const message = errorMessage(err, t("settings.integrations.connectFailed"));
      setError(message);
      onError?.(message);
    } finally {
      setBusy(false);
    }
  }

  return { connect, busy, waiting: waiting && !signedIn, cancel: () => setWaiting(false), setWaiting, error };
}
