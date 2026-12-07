import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, apiPath, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import FormMessage from "../../components/FormMessage";
import Switch from "../../components/Switch";
import { useNavigate } from "react-router-dom";
import { useConfirm } from "../../hooks/useConfirm";
import { useDeploymentMode } from "../../hooks/useDeploymentMode";
import { useToast } from "../../hooks/useToast";
import { errorMessage } from "../../lib/errorMessage";
import { appScopeLabel } from "../../lib/appScopes";
import { appTitle } from "../../lib/appName";
import { getHostPreference, onHostPreference, setHostPreference } from "../../lib/hostPreference";
import { formatDate, formatList, formatRelativeTime } from "../../lib/format";
import { openExternal } from "../../lib/openExternal";
import {
  opensInBackground,
  pluginPath,
  stopPlugin,
  useBackgroundPlugins,
  useHiddenPlugins,
  useNoticePlugins,
  usePlugins,
  useStartedPlugins,
} from "../../lib/plugins";
import { SUGGESTED_APPS, setShowSuggestedApps, useShowSuggestedApps } from "../../lib/suggestedApps";
import { SettingRow, SettingsGroup } from "./shared";
import WorksWithApps from "./WorksWithApps";

type Key = ApiResponse<"/api-keys">["keys"][number];
type AppChange = ApiResponse<"/changes/apps">["changes"][number];
type Grant = ApiResponse<"/plugins/v1/grants">["grants"][number];

/** Settings > Connected apps: the apps paired with this library and what each may do, with Revoke;
 *  on the desktop, the installed apps and whether each shows in the sidebar; on a server, the code
 *  an app types to pair. */
export default function ConnectedAppsSettings() {
  const { t } = useTranslation();
  const toast = useToast();
  const confirm = useConfirm();
  const mode = useDeploymentMode();
  const installed = usePlugins() ?? [];
  const running = useStartedPlugins();
  const navigate = useNavigate();
  const { hidden, hide, show } = useHiddenPlugins();
  const { off, setBackground } = useBackgroundPlugins();
  const { muted, setNotices } = useNoticePlugins();
  const showSuggested = useShowSuggestedApps();
  const [keys, setKeys] = useState<Key[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [changes, setChanges] = useState<AppChange[]>([]);
  // "Open inside Lifer", per app whose key may ask for it (desktop only).
  const [openInside, setOpenInside] = useState<Record<string, boolean>>({});
  // Apps allowed from Lifer (a suggested app's button) that haven't connected yet.
  const [grants, setGrants] = useState<Grant[]>([]);
  const loadGrants = useCallback(() => {
    if (mode === "desktop")
      api
        .get("/plugins/v1/grants")
        .then((r) => setGrants(r.grants))
        .catch(() => {});
  }, [mode]);
  useEffect(loadGrants, [loadGrants]);

  async function cancelGrant(g: Grant) {
    try {
      await api.delete(apiPath("/plugins/v1/grants/{pluginId}", { pluginId: g.pluginId }));
    } catch (err) {
      toast.error(errorMessage(err, t("connectedApps.cancelGrantFailed")));
    }
    loadGrants();
  }

  const load = useCallback(
    () =>
      api
        .get("/api-keys")
        .then((r) => setKeys(r.keys.filter((k) => k.pluginId)))
        .catch((err) => setError(errorMessage(err, t("connectedApps.loadFailed")))),
    [t],
  );
  const loadChanges = useCallback(
    () =>
      api
        .get("/changes/apps")
        .then((r) => setChanges(r.changes))
        .catch((err) => setError(errorMessage(err, t("connectedApps.changesLoadFailed")))),
    [t],
  );
  useEffect(() => {
    void load();
    void loadChanges();
  }, [load, loadChanges]);

  const askers = (keys ?? []).filter((k) => k.pluginId);
  const askerIds = askers.map((k) => k.pluginId!).join("\n");
  useEffect(() => {
    if (mode !== "desktop" || !askerIds) return;
    const ids = askerIds.split("\n");
    for (const id of ids) {
      getHostPreference(id)
        .then((p) => setOpenInside((was) => ({ ...was, [id]: p.openInHost })))
        .catch(() => {});
    }
    // A Yes in the dialog while this page is open.
    const offs = ids.map((id) => onHostPreference(id, (p) => setOpenInside((was) => ({ ...was, [id]: p.openInHost }))));
    return () => offs.forEach((off) => off());
  }, [mode, askerIds]);

  async function flipOpenInside(pluginId: string, on: boolean) {
    setOpenInside((was) => ({ ...was, [pluginId]: on }));
    try {
      await setHostPreference(pluginId, on);
    } catch (err) {
      setOpenInside((was) => ({ ...was, [pluginId]: !on }));
      toast.error(errorMessage(err, t("connectedApps.openInsideFailed")));
    }
  }

  async function undo(change: AppChange) {
    try {
      await api.post(apiPath("/changes/{id}/undo", { id: change.id }));
      toast.show(t("connectedApps.undone", { summary: change.summary }), { tone: "success" });
    } catch (err) {
      toast.error(errorMessage(err, t("connectedApps.undoFailed")));
    }
    await loadChanges();
  }

  // What a key may do, and when it was last used.
  const keyDescription = (k: Key) =>
    [
      formatList(
        k.permissions.map((s) => appScopeLabel(t, s)),
        "unit",
      ),
      k.lastUsedAt ? t("connectedApps.lastUsed", { date: formatDate(k.lastUsedAt) }) : t("connectedApps.neverUsed"),
    ].join(". ");

  async function revoke(key: Key) {
    const ok = await confirm({
      title: t("connectedApps.revokeTitle", { name: key.name }),
      message: t("connectedApps.revokeMessage"),
      confirmLabel: t("connectedApps.revoke"),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(apiPath("/api-keys/{id}", { id: key.id }));
      await load();
    } catch (err) {
      toast.error(errorMessage(err, t("connectedApps.revokeFailed")));
    }
  }

  // Revoking an installed app ends its access and hides it; the app itself stays installed.
  async function revokeApp(p: { id: string; name: string }) {
    const ok = await confirm({
      title: t("connectedApps.revokeTitle", { name: p.name }),
      message: t("connectedApps.revokeAppMessage"),
      confirmLabel: t("connectedApps.revoke"),
      danger: true,
    });
    if (!ok) return;
    try {
      const all = await api.get("/api-keys");
      await Promise.all(
        all.keys.filter((k) => k.pluginId === p.id).map((k) => api.delete(apiPath("/api-keys/{id}", { id: k.id }))),
      );
      hide(p.id);
      toast.show(t("connectedApps.revokedApp", { name: p.name }), { tone: "success" });
    } catch (err) {
      toast.error(errorMessage(err, t("connectedApps.revokeFailed")));
    }
    await load();
  }

  async function quit(p: { id: string }) {
    try {
      await stopPlugin(p.id);
    } catch (err) {
      toast.error(errorMessage(err, t("connectedApps.stopFailed")));
    }
  }

  async function pair() {
    try {
      setCode(await api.post("/plugins/v1/pair-codes"));
    } catch (err) {
      setError(errorMessage(err, t("connectedApps.codeFailed")));
    }
  }

  // On the desktop an installed app's key, switches and Revoke sit in its own group; this group
  // keeps the rest: apps connected by code, apps allowed but not connected yet, and their changes.
  const ownGroup = (pluginId: string | null) => mode === "desktop" && installed.some((p) => p.id === pluginId);
  const otherKeys = (keys ?? []).filter((k) => !ownGroup(k.pluginId));
  return (
    <>
      <FormMessage error={error} />
      <SettingsGroup title={t("connectedApps.paired")}>
        {keys !== null && otherKeys.length === 0 && grants.length === 0 && installed.length === 0 && (
          <SettingRow label={t("connectedApps.none")} />
        )}
        {otherKeys.map((k) => (
          <SettingRow
            key={k.id}
            label={<span className="break-words">{k.name}</span>}
            description={keyDescription(k)}
            control={
              <Button variant="secondary" size="sm" onClick={() => void revoke(k)}>
                {t("connectedApps.revoke")}
              </Button>
            }
          />
        ))}
        {grants.map((g) => (
          <SettingRow
            key={g.pluginId}
            label={<span className="break-words">{g.name}</span>}
            description={t("connectedApps.grantWaiting")}
            control={
              <Button
                variant="secondary"
                size="sm"
                aria-label={t("connectedApps.cancelGrantLabel", { name: g.name })}
                onClick={() => void cancelGrant(g)}
              >
                {t("connectedApps.cancelGrant")}
              </Button>
            }
          />
        ))}
        {mode === "server" && (
          <SettingRow
            label={t("connectedApps.pairTitle")}
            description={code ? t("connectedApps.pairCode", { code: code.code }) : t("connectedApps.pairHint")}
            control={
              <Button variant="secondary" size="sm" onClick={() => void pair()}>
                {code ? t("connectedApps.newCode") : t("connectedApps.pair")}
              </Button>
            }
          />
        )}
        {mode === "desktop" && SUGGESTED_APPS.length > 0 && (
          <SettingRow
            label={t("suggestedApps.toggle")}
            description={t("suggestedApps.toggleHint")}
            control={
              <Switch label={t("suggestedApps.toggle")} checked={showSuggested} onChange={setShowSuggestedApps} />
            }
          />
        )}
        {/* What apps with "userdata.write" changed, newest first, each undoable on its own. */}
        {changes.length > 0 && (
          <SettingRow label={t("connectedApps.changes")}>
            <ul aria-label={t("connectedApps.changes")} className="max-h-72 divide-y divide-line overflow-y-auto">
              {/* The API keeps the latest 50, so the scrolling list holds them all. */}
              {changes.map((c) => (
                <li key={c.id} className="flex min-h-9 items-center justify-between gap-item py-1">
                  <div className="min-w-0 flex-1">
                    <p className="text-callout break-words text-ink">{c.summary}</p>
                    <p className="text-footnote break-words text-muted">
                      {t("connectedApps.changeBy", { name: c.appName, when: formatRelativeTime(c.createdAt) })}
                    </p>
                  </div>
                  {c.undoneAt ? (
                    <span className="shrink-0 text-footnote text-muted">{t("connectedApps.wasUndone")}</span>
                  ) : (
                    <Button variant="secondary" size="sm" onClick={() => void undo(c)}>
                      {t("connectedApps.undo")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </SettingRow>
        )}
      </SettingsGroup>
      {/* One group per installed app, so each app's rows say whose they are. */}
      {mode === "desktop" &&
        installed.map((p) => {
          const name = appTitle(p);
          const key = keys?.find((k) => k.pluginId === p.id);
          const canAsk =
            openInside[p.id] !== undefined && (openInside[p.id] || p.capabilities.includes("host.preference"));
          const help = SUGGESTED_APPS.find((a) => a.id === p.id)?.uninstallHelp;
          return (
            <SettingsGroup key={p.id} title={name}>
              <SettingRow
                label={<span className="break-words">{t("connectedApps.versionRow", { version: p.version })}</span>}
                description={key ? keyDescription(key) : t("connectedApps.notConnected")}
                control={
                  running.has(p.id) ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={t("connectedApps.stopLabel", { name })}
                      onClick={() => void quit(p)}
                    >
                      {t("connectedApps.stop")}
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={t("connectedApps.openLabel", { name })}
                      onClick={() => navigate(pluginPath(p.id))}
                    >
                      {t("connectedApps.open")}
                    </Button>
                  )
                }
              />
              <SettingRow
                label={t("connectedApps.showInSidebarRow")}
                control={
                  <Switch
                    label={t("connectedApps.showInSidebar", { name })}
                    checked={!hidden.has(p.id)}
                    onChange={(on) => (on ? show(p.id) : hide(p.id))}
                  />
                }
              />
              {p.capabilities.includes("background") && (
                <SettingRow
                  label={t("connectedApps.openInBackground")}
                  control={
                    <Switch
                      label={t("connectedApps.openInBackgroundLabel", { name })}
                      checked={opensInBackground(p, off)}
                      onChange={(on) => setBackground(p.id, on)}
                    />
                  }
                  description={t("connectedApps.openInBackgroundHint")}
                />
              )}
              {p.capabilities.includes("notifications") && (
                <SettingRow
                  label={t("connectedApps.notices")}
                  control={
                    <Switch
                      label={t("connectedApps.noticesLabel", { name })}
                      checked={!muted.has(p.id)}
                      onChange={(on) => setNotices(p.id, on)}
                    />
                  }
                />
              )}
              {/* For apps that can ask, and any already set to open here so it can be turned off. */}
              {canAsk && (
                <SettingRow
                  label={t("connectedApps.openInside")}
                  control={
                    <Switch
                      label={t("connectedApps.openInsideLabel", { name })}
                      checked={openInside[p.id]}
                      onChange={(on) => void flipOpenInside(p.id, on)}
                    />
                  }
                />
              )}
              <SettingRow
                label={t("connectedApps.revokeAppRow")}
                description={
                  <>
                    {t("connectedApps.revokeAppHint")}{" "}
                    {help && (
                      <Button
                        variant="link"
                        size="sm"
                        aria-label={t("connectedApps.uninstallHelpLabel", { name })}
                        onClick={() => openExternal(help)}
                      >
                        {t("connectedApps.uninstallHelp")}
                      </Button>
                    )}
                  </>
                }
                control={
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-label={t("connectedApps.revokeAppLabel", { name })}
                    onClick={() => void revokeApp({ id: p.id, name })}
                  >
                    {t("connectedApps.revoke")}
                  </Button>
                }
              />
            </SettingsGroup>
          );
        })}
      <WorksWithApps />
    </>
  );
}
