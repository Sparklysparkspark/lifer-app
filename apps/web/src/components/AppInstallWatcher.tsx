// Finishes a suggested app's install in the background, wherever the user is: once the app shows
// up it says so, and hands over a licence key waiting for it (lib/appHandoff.ts). Desktop only.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useToast } from "../hooks/useToast";
import { activateLicence, handoffDone, loadHandoffs, useHandoffs } from "../lib/appHandoff";
import { platform } from "../lib/platform";
import { pluginPath, usePlugins } from "../lib/plugins";
import { SUGGESTED_APPS, detectInstalled, openInstalled } from "../lib/suggestedApps";
import { tauriInvoke } from "../lib/tauri";

const DETECT_MS = 5_000;
// How long a key waits for the opened app to connect before falling back to a paste.
export const PASTE_FALLBACK_MS = 20_000;

export default function AppInstallWatcher() {
  const { t } = useTranslation();
  const toast = useToast();
  const navigate = useNavigate();
  const desktop = tauriInvoke() !== null;
  const pending = useHandoffs();
  const plugins = usePlugins();
  // Copies installed on their own, found since Lifer started.
  const [found, setFound] = useState<ReadonlySet<string>>(new Set());
  // Apps being finished this session, so a re-render never acts twice.
  const handling = useRef(new Set<string>());
  // Copies opened so they connect and take a waiting key.
  const opened = useRef(new Set<string>());

  useEffect(() => {
    if (desktop) void loadHandoffs().catch(() => undefined);
  }, [desktop]);

  const waiting = Object.keys(pending)
    .filter((id) => !found.has(id) && !plugins?.some((p) => p.id === id))
    .join("\n");
  useEffect(() => {
    if (!waiting) return;
    let live = true;
    const look = () => {
      for (const id of waiting.split("\n"))
        detectInstalled(id)
          .then((path) => live && path && setFound((was) => new Set(was).add(id)))
          .catch(() => undefined);
    };
    look();
    const timer = window.setInterval(look, DETECT_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [waiting]);

  useEffect(() => {
    // Done with this app: its key goes, and it isn't watched again.
    const finish = (id: string) => void handoffDone(id).catch(() => undefined);

    // The key goes on the clipboard on the user's click, and the app opens to paste it there.
    const offerPaste = (id: string, name: string, key: string) =>
      toast.show(t("suggestedApps.ready.pasteKey", { name }), {
        durationMs: null,
        actions: [
          {
            label: t("suggestedApps.ready.copyKey"),
            onClick: () => {
              navigator.clipboard
                .writeText(key)
                .then(() => {
                  toast.info(t("suggestedApps.cull.keyPasteInApp", { name }));
                  finish(id);
                })
                .catch(() => toast.error(t("suggestedApps.cull.keyCopyFailed", { name })));
              void openInstalled(id).catch(() => undefined);
            },
          },
        ],
      });

    async function handOver(id: string, name: string, key: string) {
      const result = await activateLicence(id, key);
      if (result.ok) {
        toast.success(t("suggestedApps.ready.activated", { name, licensee: result.name }));
        finish(id);
      } else if ("message" in result) {
        // The key itself was refused, so it isn't kept. The app writes these words for people
        // (LicenceResult), not an error object's text.
        const { message: words } = result;
        toast.error(words);
        finish(id);
      } else offerPaste(id, name, key);
    }

    for (const [id, { key }] of Object.entries(pending)) {
      if (handling.current.has(id)) continue;
      const app = SUGGESTED_APPS.find((a) => a.id === id);
      if (!app) {
        handling.current.add(id);
        finish(id);
        continue;
      }
      const name = app.name;
      const connected = plugins?.some((p) => p.id === id) === true;
      if (connected) {
        handling.current.add(id);
        if (key) void handOver(id, name, key);
        else {
          toast.show(t("suggestedApps.ready.installed", { name }), {
            tone: "success",
            actions: [{ label: t("suggestedApps.open", { name }), onClick: () => navigate(pluginPath(id)) }],
          });
          finish(id);
        }
      } else if (found.has(id)) {
        handling.current.add(id);
        if (!key) {
          toast.show(t("suggestedApps.ready.installed", { name }), {
            tone: "success",
            actions: [
              {
                label: t("suggestedApps.open", { name }),
                onClick: () => void openInstalled(id).catch(() => undefined),
              },
            ],
          });
          finish(id);
        } else if (platform === "windows") {
          // Lifer can't show the app inside its window on Windows, so it goes straight to the paste.
          offerPaste(id, name, key);
        } else {
          handling.current.delete(id);
          if (opened.current.has(id)) continue;
          // Opened, it writes its manifest and connects; the branch above then hands the key over.
          opened.current.add(id);
          void openInstalled(id).catch(() => undefined);
          window.setTimeout(() => {
            if (handling.current.has(id)) return;
            handling.current.add(id);
            offerPaste(id, name, key);
          }, PASTE_FALLBACK_MS);
        }
      }
    }
  }, [pending, plugins, found, t, toast, navigate]);

  return null;
}
