import { useCallback, useEffect, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import Button from "../../components/Button";
import FolderPath from "../../components/FolderPath";
import FormMessage from "../../components/FormMessage";
import JobProgress from "../../components/JobProgress";
import { useServerInfo } from "../../hooks/useDeploymentMode";
import { useConfirm } from "../../hooks/useConfirm";
import { useToast } from "../../hooks/useToast";
import {
  bringOver,
  bringOverAvailable,
  RUNNING_PHASES,
  type BringOverFound,
  type BringOverStatus,
  type LibraryBackup,
} from "../../lib/bringOver";
import { errorMessage } from "../../lib/errorMessage";
import { formatBytes, formatDate } from "../../lib/format";
import { SettingLinkRow, SettingRow, SettingsGroup } from "./shared";

const POLL_MS = 1000;
// A plain copy this big runs long enough to say why.
const SLOW_COPY_BYTES = 10 * 1024 ** 3;
// Lifer's app data folder, by its identifier on every system.
const LIFER_APP_DATA = /[\\/]app\.lifer\.desktop[\\/]/;

/** Beaver on the desktop: bring Lifer's library over, follow the copy, move it back, and the
 *  backups the moves left. Renders nothing anywhere else. */
export default function BringOverGroup() {
  return bringOverAvailable() ? <BringOver /> : null;
}

const fetchAll = () =>
  Promise.all([
    bringOver.find().catch(() => null),
    bringOver.status().catch(() => null),
    bringOver.backups().catch((): LibraryBackup[] => []),
  ]);

function BringOver() {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const toast = useToast();
  const dataDir = useServerInfo()?.dataDir;
  const [found, setFound] = useState<BringOverFound | null>(null);
  const [status, setStatus] = useState<BringOverStatus | null>(null);
  const [backups, setBackups] = useState<LibraryBackup[]>([]);
  const [busy, setBusy] = useState<"start" | "cancel" | "back" | "check" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      fetchAll().then(([f, s, b]) => {
        setFound(f);
        setStatus(s);
        setBackups(b);
      }),
    [],
  );
  useEffect(() => {
    fetchAll().then(([f, s, b]) => {
      setFound(f);
      setStatus(s);
      setBackups(b);
    });
  }, []);

  const running = !!status && RUNNING_PHASES.includes(status.phase);
  // Polled only while the job runs; it keeps going if this page or the window closes.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      bringOver
        .status()
        .then((s) => {
          setStatus(s);
          if (!RUNNING_PHASES.includes(s.phase)) void load();
        })
        .catch(() => {});
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [running, load]);

  async function act(kind: "start" | "cancel" | "back" | "check", run: () => Promise<unknown>, failed: string) {
    setBusy(kind);
    setError(null);
    try {
      await run();
      await load();
    } catch (err) {
      setError(errorMessage(err, failed));
    } finally {
      setBusy(null);
    }
  }

  async function remove(backup: LibraryBackup) {
    const ok = await confirm({
      title: t("settings.library.bringOver.removeTitle"),
      message: t("settings.library.bringOver.removeMessage", { name: backup.label }),
      confirmLabel: t("settings.library.bringOver.remove"),
      danger: true,
    });
    if (!ok) return;
    try {
      await bringOver.removeBackup(backup.id);
      toast.success(t("settings.library.bringOver.removed", { name: backup.label }));
    } catch (err) {
      toast.error(errorMessage(err, t("settings.library.bringOver.removeFailed")));
    }
    setBackups(await bringOver.backups().catch(() => backups));
  }

  const start = () => void act("start", bringOver.start, t("settings.library.bringOver.startFailed"));
  const cancel = () => void act("cancel", bringOver.cancel, t("settings.library.bringOver.cancelFailed"));
  const check = () => void act("check", load, t("settings.library.bringOver.startFailed"));
  const moveBack = () => void act("back", bringOver.moveBack, t("settings.library.bringOver.moveBackFailed"));

  const phase = status?.phase ?? "idle";
  const done = phase === "done";
  if (!found && !backups.length && !running && !done && phase !== "ready" && phase !== "failed") return null;

  const canCancel = phase === "copying" || phase === "checking";
  const slow = phase === "copying" && found && !found.clone && (status?.bytesTotal ?? 0) > SLOW_COPY_BYTES;
  const at = status?.summary?.broughtOverAt;

  return (
    <SettingsGroup title={t("settings.library.bringOver.title")}>
      {running && status && (
        <SettingRow label={t("settings.library.bringOver.running")}>
          <JobProgress
            status={{
              running: true,
              phase,
              downloadedBytes: phase === "copying" ? status.bytesDone : null,
              totalBytes: phase === "copying" ? status.bytesTotal : null,
              processed: null,
              total: null,
              currentItem: null,
              error: null,
              cancelRequested: busy === "cancel",
              cancelled: false,
            }}
            phases={{
              copying: { label: t("settings.library.bringOver.copying"), progress: "bytes" },
              checking: { label: t("settings.library.bringOver.checking"), progress: "none" },
              switching: { label: t("settings.library.bringOver.switching"), progress: "none" },
              merging: { label: t("settings.library.bringOver.checking"), progress: "none" },
            }}
            detail={slow ? t("settings.library.bringOver.slow") : undefined}
            onCancel={canCancel ? cancel : undefined}
          />
        </SettingRow>
      )}

      {!running && phase === "ready" && <SettingRow label={t("settings.library.bringOver.mergeLater")} />}

      {!running && phase === "failed" && (
        <SettingRow
          label={t("settings.library.bringOver.stopped")}
          control={
            <Button size="sm" variant="secondary" loading={busy === "start"} onClick={start}>
              {t("common.retry")}
            </Button>
          }
        >
          <FormMessage error={status?.error ?? t("settings.library.bringOver.startFailed")} />
        </SettingRow>
      )}

      {!running && phase === "idle" && found && (
        <SettingRow
          label={t("settings.library.bringOver.found")}
          description={
            <>
              {found.libraryFolder && <FolderPath path={found.libraryFolder} wrap />}
              <span className="mt-0.5 block">
                {found.blocked
                  ? blockedText(t, found)
                  : t("settings.library.bringOver.size", { size: formatBytes(found.bytes) })}
              </span>
            </>
          }
          control={
            found.blocked ? (
              <Button size="sm" variant="secondary" loading={busy === "check"} onClick={check}>
                {t("settings.library.bringOver.checkAgain")}
              </Button>
            ) : (
              <Button size="sm" variant="secondary" loading={busy === "start"} onClick={start}>
                {t("settings.library.bringOver.start")}
              </Button>
            )
          }
        />
      )}

      {done && (
        <SettingRow
          label={
            at
              ? t("settings.library.bringOver.doneOn", { date: formatDate(at * 1000) })
              : t("settings.library.bringOver.done")
          }
          control={
            <Button size="sm" variant="secondary" loading={busy === "back"} onClick={moveBack}>
              {t("settings.library.bringOver.moveBack")}
            </Button>
          }
        />
      )}
      {done && dataDir && LIFER_APP_DATA.test(dataDir) && (
        <SettingLinkRow
          to="/settings/storage"
          label={t("settings.library.bringOver.insideAppData")}
          description={t("settings.library.bringOver.insideAppDataAction")}
        />
      )}

      {error && (
        <div className="px-panel py-3">
          <FormMessage error={error} />
        </div>
      )}

      {backups.map((b) => (
        <SettingRow
          key={b.id}
          label={b.label}
          description={formatBytes(b.bytes)}
          control={
            <Button size="sm" variant="secondary" onClick={() => void remove(b)}>
              {t("settings.library.bringOver.remove")}
            </Button>
          }
        />
      ))}
    </SettingsGroup>
  );
}

const BLOCKED_KEYS = {
  updating: "settings.library.bringOver.blocked.updating",
  moving: "settings.library.bringOver.blocked.moving",
  newer: "settings.library.bringOver.blocked.newer",
  "older-database": "settings.library.bringOver.blocked.older",
  "no-room": "settings.library.bringOver.blocked.noRoom",
} as const;

function blockedText(t: TFunction, found: BringOverFound): string {
  return t(BLOCKED_KEYS[found.blocked ?? "no-room"], { size: formatBytes(found.bytes) });
}

// The bring-over time last toasted, so the toast shows once per bring-over.
const TOASTED_KEY = "beaver:broughtOverToasted";
const TOAST_WITHIN_S = 24 * 60 * 60;

/** Once the switch reloads the window onto the brought-over library: "Your Lifer library is here". */
export function BroughtOverToast() {
  const { t } = useTranslation();
  const toast = useToast();
  useEffect(() => {
    if (!bringOverAvailable()) return;
    bringOver
      .status()
      .then((s) => {
        const at = s.phase === "done" ? s.summary?.broughtOverAt : undefined;
        if (!at || localStorage.getItem(TOASTED_KEY) === String(at)) return;
        localStorage.setItem(TOASTED_KEY, String(at));
        if (Date.now() / 1000 - at < TOAST_WITHIN_S) toast.success(t("settings.library.bringOver.here"));
      })
      .catch(() => {});
    // Once per window load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
