import { useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import type { StorageVolume } from "@lifer/shared";
import { api, apiPath, ApiError } from "../../api/client";
import Button from "../../components/Button";
import { FolderBrowser } from "../../components/FolderPicker";
import { pickFolderNative } from "../../lib/pickFolderNative";
import FormMessage from "../../components/FormMessage";
import { useConfirm } from "../../hooks/useConfirm";
import { useDeploymentMode, useIsTauri } from "../../hooks/useDeploymentMode";
import { useToast } from "../../hooks/useToast";
import { errorMessage } from "../../lib/errorMessage";
import { formatBytes, formatDate } from "../../lib/format";
import { checkImportSpace } from "../../lib/importSpace";
import { ignore } from "../../lib/ignore";
import { tauriInvoke } from "../../lib/tauri";
import { changeLibraryFolder } from "../../lib/libraryFolderChange";
import TextField from "../../components/TextField";
import Menu, { MenuItem, MenuPanel } from "../../components/Menu";
import { RowRenameField } from "../../components/ManageListPage";
import { useDropdownMenu } from "../../hooks/useDropdownMenu";
import { SettingRow, SettingsGroup } from "./shared";
import FolderPath from "../../components/FolderPath";
import ArchiveHealthRows from "./ArchiveHealthRows";
import MovedPhotosGroup from "./MovedPhotosGroup";
import ConnectShareButton from "../../components/ConnectShareButton";
import { revealPlace } from "../../lib/platform";
import { fetchLibraryLocations, LIBRARY_LOCATION_CONNECTED, type LibraryLocation } from "../../lib/libraryLocations";

export default function StorageSettings() {
  const { t } = useTranslation();
  return (
    <>
      <SettingsGroup title={t("settings.storage.title")}>
        <StorageLocationRow />
        <FreeSpaceRow />
        <StorageVolumesRows />
        <LibraryLocationRows />
        <ArchiveHealthRows />
      </SettingsGroup>
      <MovedPhotosGroup />
      <RemoveAllDataSection />
    </>
  );
}

// Plain status, always shown; the dismissible banner is the only nag.
export function FreeSpaceRow() {
  const { t } = useTranslation();
  const [free, setFree] = useState<number | null>(null);
  useEffect(() => {
    void (async () => setFree((await checkImportSpace(0, 0)).free))().catch(ignore);
  }, []);
  if (free === null) return null;
  return <SettingRow label={t("settings.storage.freeSpace.label")} description={formatBytes(free)} />;
}

// Only a desktop API can move the library; a server's folder is whatever LIFER_STORAGE_DIR mounts at /data.
function StorageLocationRow() {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const [available, setAvailable] = useState(false);
  const [changeable, setChangeable] = useState(false);
  const [currentDataDir, setCurrentDataDir] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => {
    api
      .get("/settings/storage")
      .then((res) => {
        setAvailable(true);
        setChangeable(res.changeable);
        setCurrentDataDir(res.dataDir);
      })
      .catch(() => setAvailable(false));
  }, []);

  // `merge`: the folder already holds files (another Lifer library), and the user chose to add to it.
  async function moveTo(newPath: string, merge = false) {
    const ok = await confirm(
      merge
        ? {
            title: t("settings.storage.location.mergeConfirm.title"),
            message: `${t("settings.storage.location.mergeConfirm.message", { from: currentDataDir, to: newPath })} ${t("settings.storage.location.restartWarning")}`,
            confirmLabel: t("settings.storage.location.mergeConfirm.confirm"),
          }
        : {
            title: t("settings.storage.location.moveConfirm.title"),
            message: `${t("settings.storage.location.moveConfirm.message", { from: currentDataDir, to: newPath })} ${t("settings.storage.location.restartWarning")}`,
            confirmLabel: t("settings.storage.location.moveConfirm.confirm"),
          },
    );
    if (!ok) return;
    setSaving(true);
    setError(null);
    setResult(null);
    try {
      let outcome;
      try {
        outcome = await changeLibraryFolder(newPath, merge);
      } catch (err) {
        if (!merge && err instanceof ApiError && err.code === "folder_not_empty") {
          setSaving(false);
          return await moveTo(newPath, true);
        }
        throw err;
      }
      if (outcome.kind === "restarting") return;
      setBrowsing(false);
      if (outcome.kind === "importsRunning") setError(t("settings.storage.location.importsRunning"));
      else if (outcome.kind === "launchConfigFailed") {
        setCurrentDataDir(outcome.dataDir);
        console.error(outcome.error);
        setError(t("settings.storage.location.saveForLaunchFailed", { folder: outcome.dataDir }));
      } else {
        setCurrentDataDir(newPath);
        setResult(t(outcome.filesMoved ? "settings.storage.location.moved" : "settings.storage.location.saved"));
      }
    } catch (err) {
      setError(errorMessage(err, t("settings.storage.location.moveFailed")));
    } finally {
      setSaving(false);
    }
  }

  async function chooseFolder() {
    const native = await pickFolderNative();
    if (native === undefined) {
      setBrowsing(true);
      return;
    }
    if (native === null) return;
    await moveTo(native);
  }

  if (!available) return null;

  const path = currentDataDir ? <FolderPath path={currentDataDir} /> : null;

  if (!changeable) {
    return (
      <SettingRow
        label={t("settings.storage.location.label")}
        description={
          <>
            {path}
            <span className="mt-0.5 block">{t("settings.storage.location.containerHint")}</span>
          </>
        }
      />
    );
  }

  return (
    <SettingRow
      label={t("settings.storage.location.label")}
      description={path}
      control={
        !browsing && (
          <Button variant="secondary" size="sm" onClick={chooseFolder} loading={saving}>
            {t("settings.storage.location.move")}
          </Button>
        )
      }
    >
      {browsing && <FolderBrowser onChoose={moveTo} onCancel={() => setBrowsing(false)} />}
      {(error || result) && <FormMessage error={error} success={result} />}
    </SettingRow>
  );
}

// Desktop: register external drives with their live connected state. Server: a read-only list of
// LIFER_LIBRARY_ROOTS, which are configured in docker-compose.
export function StorageVolumesRows() {
  const { t } = useTranslation();
  const isDesktopApi = useDeploymentMode() === "desktop";
  const toast = useToast();
  const [available, setAvailable] = useState(false);
  const [volumes, setVolumes] = useState<StorageVolume[] | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const { openKey, setOpenKey, ref: menuRef } = useDropdownMenu<string>();

  function load() {
    api
      .get("/storage-volumes")
      .then((res) => {
        setAvailable(true);
        setVolumes(res.volumes);
      })
      .catch(() => setAvailable(false));
  }
  useEffect(load, []);

  async function chooseFolder() {
    setError(null);
    const native = await pickFolderNative();
    if (native === undefined) {
      setBrowsing(true);
      return;
    }
    if (native === null) return;
    choosePath(native);
  }

  // The folder's own name is a good first guess; the user can still change it.
  function choosePath(path: string) {
    setPendingPath(path);
    setLabel(path.split(/[\\/]/).filter(Boolean).pop() ?? "");
  }

  async function registerThisFolder() {
    if (!pendingPath) return;
    if (!label.trim()) {
      setError(t("settings.storage.drives.nameRequired"));
      return;
    }
    setSaving(true);
    setError(null);
    setResult(null);
    try {
      const res = await api.post("/storage-volumes", {
        path: pendingPath,
        label: label.trim(),
      });
      setPendingPath(null);
      setLabel("");
      if (res.readopted) setResult(t("settings.storage.drives.readopted", { count: res.readopted }));
      load();
    } catch (err) {
      setError(errorMessage(err, t("settings.storage.drives.registerFailed")));
    } finally {
      setSaving(false);
    }
  }

  async function mutate(action: () => Promise<unknown>, failure: string) {
    try {
      await action();
      load();
      return true;
    } catch (err) {
      toast.error(errorMessage(err, failure));
      return false;
    }
  }

  // Nothing on disk changes, so it acts at once. Undo adds the drive back, which needs it plugged in.
  async function remove(v: StorageVolume) {
    const removed = await mutate(
      () => api.delete(apiPath("/storage-volumes/{id}", { id: v.id })),
      t("settings.storage.drives.removeFailed"),
    );
    if (!removed) return;
    if (!v.connected || !v.mountPath) {
      toast.show(t("settings.storage.drives.removedOffline", { name: v.label }));
      return;
    }
    const path = v.mountPath;
    const undo = () =>
      mutate(async () => {
        const added = await api.post("/storage-volumes", { path, label: v.label });
        if (v.isDefault) await api.put(apiPath("/storage-volumes/{id}/default", { id: added.id }), {});
      }, t("settings.storage.drives.registerFailed"));
    toast.show(t("settings.storage.drives.removed", { name: v.label }), {
      actions: [{ label: t("common.undo"), onClick: () => void undo() }],
    });
  }

  function setDefault(id: string) {
    void mutate(
      () => api.put(apiPath("/storage-volumes/{id}/default", { id }), {}),
      t("settings.storage.drives.setDefaultFailed"),
    );
  }

  async function rename(id: string) {
    if (!renameValue.trim()) return setRenamingId(null);
    if (
      await mutate(
        () => api.put(apiPath("/storage-volumes/{id}", { id }), { label: renameValue.trim() }),
        t("settings.storage.drives.renameFailed"),
      )
    ) {
      setRenamingId(null);
    }
  }

  if (!available) return null;

  if (!isDesktopApi) {
    return (
      <>
        <SettingRow
          label={t("settings.storage.roots.label")}
          description={t(
            volumes && volumes.length > 0 ? "settings.storage.roots.configured" : "settings.storage.roots.none",
          )}
        >
          {!(volumes && volumes.length > 0) && (
            <ol className="list-decimal space-y-1 pl-5 text-footnote text-muted">
              <li>
                <Trans i18nKey="settings.storage.roots.stepMount" components={{ code: <code /> }} />
              </li>
              <li>
                <Trans i18nKey="settings.storage.roots.stepSet" components={{ code: <code /> }} />
              </li>
              <li>{t("settings.storage.roots.stepRedeploy")}</li>
            </ol>
          )}
        </SettingRow>
        {volumes?.map((v) => (
          <SettingRow
            key={v.id}
            label={v.label}
            description={<FolderPath path={v.rootPath ?? v.mountPath ?? ""} />}
            control={<ConnectedLabel connected={v.connected} offline={t("settings.storage.drives.notFound")} />}
          />
        ))}
      </>
    );
  }

  return (
    <>
      <SettingRow
        label={t("settings.storage.drives.label")}
        description={t("settings.storage.drives.description")}
        control={
          !browsing &&
          !pendingPath && (
            <Button variant="secondary" size="sm" onClick={chooseFolder}>
              {t("settings.storage.drives.add")}
            </Button>
          )
        }
      >
        {browsing && !pendingPath && (
          <FolderBrowser
            onChoose={(path) => {
              setBrowsing(false);
              choosePath(path);
            }}
            onCancel={() => setBrowsing(false)}
          />
        )}
        {pendingPath && (
          <>
            <FolderPath path={pendingPath} className="text-footnote" />
            <TextField
              size="sm"
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={t("settings.storage.drives.namePlaceholder")}
              aria-label={t("settings.storage.drives.nameLabel")}
              className="max-w-sm"
            />
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={registerThisFolder} loading={saving}>
                {t("settings.storage.drives.addConfirm")}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setPendingPath(null);
                  setLabel("");
                }}
              >
                {t("common.cancel")}
              </Button>
            </div>
          </>
        )}
        {(error || result) && <FormMessage error={error} success={result} />}
      </SettingRow>
      {volumes?.map((v) => (
        <SettingRow
          key={v.id}
          label={
            renamingId === v.id ? (
              <RowRenameField
                label={t("settings.storage.drives.nameLabel")}
                value={renameValue}
                onChange={setRenameValue}
                onSave={() => void rename(v.id)}
                onCancel={() => setRenamingId(null)}
                saving={false}
              />
            ) : v.isDefault ? (
              t("settings.storage.drives.defaultLabel", { name: v.label })
            ) : (
              v.label
            )
          }
          description={
            <>
              <ConnectedLabel connected={v.connected} />
              {" · "}
              {v.connected && v.mountPath ? (
                <FolderPath path={v.mountPath} className="inline" />
              ) : (
                t("settings.storage.drives.lastSeen", {
                  date: formatDate(v.lastSeenAt, "dateTime") || t("settings.storage.drives.lastSeenUnknown"),
                })
              )}
              {v.managedByEnv && ` · ${t("settings.storage.drives.managedByEnv")}`}
            </>
          }
          control={
            !v.managedByEnv &&
            renamingId !== v.id && (
              <Menu
                open={openKey === v.id}
                onToggle={() => setOpenKey(openKey === v.id ? null : v.id)}
                menuRef={menuRef}
                className="relative shrink-0"
                trigger="plain"
              >
                <MenuPanel className="whitespace-nowrap">
                  <MenuItem
                    onSelect={() => {
                      setRenamingId(v.id);
                      setRenameValue(v.label);
                    }}
                  >
                    {t("common.rename")}
                  </MenuItem>
                  {!v.isDefault && (
                    <MenuItem onSelect={() => setDefault(v.id)}>{t("settings.storage.drives.makeDefault")}</MenuItem>
                  )}
                  <MenuItem onSelect={() => void remove(v)}>{t("settings.storage.drives.remove")}</MenuItem>
                </MenuPanel>
              </Menu>
            )
          }
        />
      ))}
    </>
  );
}

// Every drive and share holding library photos, with whether Lifer can reach it now. Only shown
// when the library spans more than this computer's own disk.
export function LibraryLocationRows() {
  const { t } = useTranslation();
  const toast = useToast();
  const desktop = useDeploymentMode() === "desktop";
  const [locations, setLocations] = useState<LibraryLocation[]>([]);

  useEffect(() => {
    const load = () => void fetchLibraryLocations().then(setLocations, ignore("Couldn't load the library locations"));
    load();
    window.addEventListener("focus", load);
    window.addEventListener(LIBRARY_LOCATION_CONNECTED, load);
    return () => {
      window.removeEventListener("focus", load);
      window.removeEventListener(LIBRARY_LOCATION_CONNECTED, load);
    };
  }, []);

  if (locations.length === 0) return null;
  const reveal = (mountPath: string) =>
    api
      .post("/storage-volumes/library-locations/reveal", { mountPath })
      .catch(() => toast.error(t("species.edits.revealFailed")));
  return (
    <>
      <SettingRow label={t("libraryLocations.label")} description={t("libraryLocations.description")} />
      {locations.map((l) => (
        <SettingRow
          key={l.mountPath}
          label={l.name}
          description={
            <>
              {l.status === "not_responding" ? (
                <span className="text-footnote text-muted">{t("libraryLocations.notResponding")}</span>
              ) : (
                <ConnectedLabel connected={l.status === "connected"} />
              )}
              {" · "}
              <FolderPath path={l.mountedAt ?? l.mountPath} className="inline" />
              {l.status === "not_connected" && l.serverConnected && ` · ${t("libraryLocations.serverConnected")}`}
            </>
          }
          control={
            desktop &&
            (l.status === "connected" ? (
              <Button variant="secondary" size="sm" onClick={() => void reveal(l.mountPath)}>
                {t("photoMenu.revealInFinder", { place: revealPlace() })}
              </Button>
            ) : (
              l.status === "not_connected" &&
              l.connectable && <ConnectShareButton mountPath={l.mountPath} name={l.name} />
            ))
          }
        />
      ))}
    </>
  );
}

const REMOVE_CONFIRM_WORD = "remove";

// The desktop app's local library only: the command refuses any other page (remove_data.rs), so a
// connected server's Settings never shows it. Everything Lifer keeps on this computer goes, then the
// app quits; photo library folders are never touched.
export function RemoveAllDataSection() {
  const { t } = useTranslation();
  const isDesktopLibrary = useDeploymentMode() === "desktop";
  const isTauri = useIsTauri();
  const [libraryFolder, setLibraryFolder] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isDesktopLibrary || !isTauri) return;
    api
      .get("/settings/storage")
      .then((res) => setLibraryFolder(res.dataDir))
      .catch(ignore("Couldn't read the library folder"));
  }, [isDesktopLibrary, isTauri]);

  if (!isDesktopLibrary || !isTauri) return null;

  const remove = async () => {
    const invoke = tauriInvoke();
    if (!invoke) return;
    setRemoving(true);
    setError(null);
    try {
      // The app quits once it's done, so success never comes back here.
      await invoke("remove_all_data");
    } catch (err) {
      setError(errorMessage(err, t("settings.storage.removeAll.failed")));
      setRemoving(false);
    }
  };

  return (
    <SettingsGroup title={t("settings.storage.removeAll.group")}>
      <SettingRow
        label={t("settings.storage.removeAll.label")}
        description={t("settings.storage.removeAll.description")}
        control={
          !open && (
            <Button variant="danger" size="sm" onClick={() => setOpen(true)}>
              {t("settings.storage.removeAll.open")}
            </Button>
          )
        }
      >
        {open && (
          <div className="space-y-3 text-callout text-ink">
            <p>{t("settings.storage.removeAll.listIntro")}</p>
            <ul className="list-disc space-y-1 pl-5">
              <li>{t("settings.storage.removeAll.listDatabase")}</li>
              <li>{t("settings.storage.removeAll.listDownloads")}</li>
              <li>{t("settings.storage.removeAll.listSettings")}</li>
              <li>{t("settings.storage.removeAll.listApps")}</li>
            </ul>
            <p>
              <strong>{t("settings.storage.removeAll.photosKept")}</strong>
              {libraryFolder ? (
                <>
                  {" "}
                  <Trans
                    i18nKey="settings.storage.removeAll.photosFolder"
                    values={{ folder: libraryFolder }}
                    components={{ code: <code className="break-all" /> }}
                  />
                </>
              ) : null}{" "}
              {t("settings.storage.removeAll.reimportHint")}
            </p>
            <label className="block">
              <Trans
                i18nKey="settings.storage.removeAll.typeToConfirm"
                values={{ word: REMOVE_CONFIRM_WORD }}
                components={{ b: <strong /> }}
              />
              <TextField
                className="mt-1 max-w-xs"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
                aria-label={t("settings.storage.removeAll.typeToConfirmLabel", { word: REMOVE_CONFIRM_WORD })}
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="danger"
                size="sm"
                disabled={typed.trim().toLowerCase() !== REMOVE_CONFIRM_WORD}
                loading={removing}
                onClick={() => void remove()}
              >
                {t("settings.storage.removeAll.confirm")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={removing}
                onClick={() => {
                  setOpen(false);
                  setTyped("");
                }}
              >
                {t("common.cancel")}
              </Button>
            </div>
            <FormMessage error={error} />
          </div>
        )}
      </SettingRow>
    </SettingsGroup>
  );
}

function ConnectedLabel({ connected, offline }: { connected: boolean; offline?: string }) {
  const { t } = useTranslation();
  return (
    // design-token: the same success green as FormMessage, which has no theme token yet.
    <span className={`text-footnote ${connected ? "text-emerald-700 dark:text-emerald-400" : "text-muted"}`}>
      {connected ? t("settings.storage.drives.connected") : (offline ?? t("settings.storage.drives.notConnected"))}
    </span>
  );
}
