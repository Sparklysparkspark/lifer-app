import { useCallback, useEffect, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { api, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import FolderPath from "../../components/FolderPath";
import FormMessage from "../../components/FormMessage";
import JobProgress, { type JobProgressStatus } from "../../components/JobProgress";
import SearchInput from "../../components/SearchInput";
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
import { appBuild } from "../../lib/appBuild";
import { errorMessage } from "../../lib/errorMessage";
import { formatBytes, formatDate } from "../../lib/format";
import { tauriInvoke } from "../../lib/tauri";
import MergeReview from "./MergeReview";
import { SettingLinkRow, SettingRow, SettingsGroup } from "./shared";

type Merge = ApiResponse<"/library/merge">;

const POLL_MS = 1000;
const MERGE_POLL_MS = 2000;
// A plain copy this big runs long enough to say why.
const SLOW_COPY_BYTES = 10 * 1024 ** 3;
// Before the API's merge job reports: an indeterminate bar.
const MERGE_STARTING: JobProgressStatus = {
  running: true,
  phase: "merging",
  downloadedBytes: null,
  totalBytes: null,
  processed: null,
  total: null,
  currentItem: null,
  error: null,
  cancelRequested: false,
  cancelled: false,
};
// Past this many names a list gets a filter.
const FILTER_PAST = 8;

/** Beaver on the desktop: bring Lifer's library over (merging Beaver's own photos in), follow it,
 *  review or undo the merge, move it back, and the backups the moves left. Renders nothing anywhere else. */
export default function BringOverGroup() {
  if (bringOverAvailable()) return <BringOver />;
  // Lifer, once a library moved back from Beaver: the copies set aside, so they can be removed.
  return tauriInvoke() ? <SetAsideCopies /> : null;
}

function SetAsideCopies() {
  const { t } = useTranslation();
  const [backups, setBackups] = useState<LibraryBackup[]>([]);
  useEffect(() => {
    bringOver
      .backups()
      .then(setBackups)
      .catch(() => {});
  }, []);
  if (!backups.length) return null;
  return (
    <SettingsGroup title={t("settings.library.bringOver.backupsTitle")}>
      <BackupRows backups={backups} onChange={setBackups} />
    </SettingsGroup>
  );
}

/** One row per set-aside copy, each removed only after a confirm, since it can't be undone. */
function BackupRows({ backups, onChange }: { backups: LibraryBackup[]; onChange: (b: LibraryBackup[]) => void }) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const toast = useToast();

  async function remove(backup: LibraryBackup) {
    const name = backupLabel(t, backup);
    const ok = await confirm({
      title: t("settings.library.bringOver.removeTitle"),
      message: t("settings.library.bringOver.removeMessage", { name }),
      confirmLabel: t("settings.library.bringOver.remove"),
      danger: true,
    });
    if (!ok) return;
    try {
      await bringOver.removeBackup(backup.id);
      toast.success(t("settings.library.bringOver.removed", { name }));
    } catch (err) {
      toast.error(errorMessage(err, t("settings.library.bringOver.removeFailed")));
    }
    onChange(await bringOver.backups().catch(() => backups));
  }

  return backups.map((b) => (
    <SettingRow
      key={b.id}
      label={backupLabel(t, b)}
      description={formatBytes(b.bytes)}
      control={
        <Button size="sm" variant="secondary" onClick={() => void remove(b)}>
          {t("settings.library.bringOver.remove")}
        </Button>
      }
    />
  ));
}

const fetchAll = () =>
  Promise.all([
    bringOver.find().catch(() => null),
    bringOver.status().catch(() => null),
    bringOver.backups().catch((): LibraryBackup[] => []),
    api
      .get("/settings/library-state")
      .then((s) => s.photos)
      .catch(() => 0),
  ]);

function BringOver() {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [found, setFound] = useState<BringOverFound | null>(null);
  const [status, setStatus] = useState<BringOverStatus | null>(null);
  const [backups, setBackups] = useState<LibraryBackup[]>([]);
  const [ownPhotos, setOwnPhotos] = useState(0);
  const [merge, setMerge] = useState<Merge | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState<"start" | "cancel" | "back" | "check" | "other" | "undo" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const apply = useCallback(([f, s, b, own]: Awaited<ReturnType<typeof fetchAll>>) => {
    setFound(f);
    setStatus(s);
    setBackups(b);
    setOwnPhotos(own);
  }, []);
  const load = useCallback(() => fetchAll().then(apply), [apply]);
  useEffect(() => {
    void fetchAll().then(apply);
  }, [apply]);

  const phase = status?.phase ?? "idle";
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

  // The merge's own record: its progress while it runs (or undoes), then its summary.
  const mergeLive = phase === "merging" || !!merge?.running;
  const withMerge = phase === "merging" || phase === "done";
  useEffect(() => {
    if (!withMerge) return;
    const get = () =>
      api
        .get("/library/merge")
        .then(setMerge)
        .catch(() => {});
    void get();
    if (!mergeLive) return;
    const timer = setInterval(get, MERGE_POLL_MS);
    return () => clearInterval(timer);
  }, [withMerge, mergeLive]);

  async function act(kind: NonNullable<typeof busy>, run: () => Promise<unknown>, failed: string) {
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

  async function undo(added: number) {
    // confirm-ok: once undone, the merge can't be run again.
    const ok = await confirm({
      title: t("settings.library.bringOver.undoTitle"),
      message: t("settings.library.bringOver.undoMessage", { count: added }),
      confirmLabel: t("settings.library.bringOver.undo"),
      danger: true,
    });
    if (!ok) return;
    await act(
      "undo",
      async () => {
        await api.post("/library/merge/undo");
        setMerge(await api.get("/library/merge"));
      },
      t("settings.library.bringOver.undoFailed"),
    );
  }

  const start = () => void act("start", bringOver.start, t("settings.library.bringOver.startFailed"));
  const cancel = () => void act("cancel", bringOver.cancel, t("settings.library.bringOver.cancelFailed"));
  const check = () => void act("check", load, t("settings.library.bringOver.startFailed"));
  const openOther = () => void act("other", bringOver.openOther, t("settings.library.bringOver.openLiferFailed"));
  const moveBack = () => void act("back", bringOver.moveBack, t("settings.library.bringOver.moveBackFailed"));

  const done = phase === "done";
  if (!found && !backups.length && !running && !done && phase !== "ready" && phase !== "failed") return null;

  const copying = running && phase !== "merging";
  const canCancel = phase === "copying" || phase === "checking";
  const slow = phase === "copying" && found && !found.clone && (status?.bytesTotal ?? 0) > SLOW_COPY_BYTES;
  const at = status?.summary?.broughtOverAt;
  const summary = merge?.summary?.finishedAt ? merge.summary : null;
  const undoing = merge?.running && merge.phase === "undoing";
  // The shell stopped the merge on an error; Retry picks it up where it stopped.
  const mergeStopped = phase === "merging" && !!status?.error;

  return (
    <SettingsGroup title={t("settings.library.bringOver.title")}>
      {copying && status && (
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
            }}
            detail={slow ? t("settings.library.bringOver.slow") : undefined}
            onCancel={canCancel ? cancel : undefined}
          />
        </SettingRow>
      )}

      {phase === "merging" && !mergeStopped && (
        <SettingRow
          label={t("settings.library.bringOver.merging")}
          description={t("settings.library.bringOver.keepUsing")}
        >
          <JobProgress
            status={merge?.running ? merge : MERGE_STARTING}
            phases={{
              merging: {
                label: merge?.summary
                  ? t("settings.library.bringOver.soFar", {
                      added: merge.summary.added,
                      already: merge.summary.alreadyThere,
                    })
                  : t("settings.library.bringOver.mergingStep"),
                progress: "bar",
              },
            }}
          />
        </SettingRow>
      )}

      {mergeStopped && (
        <SettingRow
          label={t("settings.library.bringOver.mergeStopped")}
          control={
            <Button size="sm" variant="secondary" loading={busy === "start"} onClick={start}>
              {t("common.retry")}
            </Button>
          }
        >
          <FormMessage error={status?.error ?? t("settings.library.bringOver.startFailed")} />
        </SettingRow>
      )}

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

      {!running && (phase === "idle" || phase === "ready") && found && (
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
              {!found.blocked && ownPhotos > 0 && (
                <span className="mt-0.5 block">{t("settings.library.bringOver.mergeNote")}</span>
              )}
            </>
          }
          control={
            found.blocked ? (
              <div className="flex flex-col items-stretch gap-2">
                {OPEN_LIFER.has(found.blocked) && (
                  <Button size="sm" variant="secondary" loading={busy === "other"} onClick={openOther}>
                    {t("settings.library.bringOver.openLifer")}
                  </Button>
                )}
                <Button size="sm" variant="secondary" loading={busy === "check"} onClick={check}>
                  {t("settings.library.bringOver.checkAgain")}
                </Button>
              </div>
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

      {done && undoing && merge && (
        <SettingRow label={t("settings.library.bringOver.undoing")}>
          <JobProgress status={merge} phases={{ undoing: { label: t("settings.library.bringOver.undoingStep") } }} />
        </SettingRow>
      )}

      {done && summary && !undoing && summary.undoneAt && (
        <SettingRow
          label={t("settings.library.bringOver.undoneOn", { date: formatDate(summary.undoneAt) })}
          description={t("settings.library.bringOver.undoneNote")}
        />
      )}

      {done && summary && !undoing && !summary.undoneAt && (
        <>
          <SettingRow
            label={t("settings.library.bringOver.merged", {
              added: summary.added,
              already: summary.alreadyThere,
            })}
            control={
              <Button size="sm" variant="secondary" onClick={() => setReviewing(true)}>
                {t("settings.library.bringOver.reviewButton")}
              </Button>
            }
          />
          {summary.keptBoth.length > 0 && (
            <SettingRow
              label={t("settings.library.bringOver.keptBoth", { count: summary.keptBoth.length })}
              description={t("settings.library.bringOver.keptBothNote")}
            >
              <NameList
                label={t("settings.library.bringOver.keptBoth", { count: summary.keptBoth.length })}
                names={summary.keptBoth.map((k) => ({
                  name: k.name,
                  kind: t(
                    k.kind === "album"
                      ? "settings.library.bringOver.review.kind.album"
                      : "settings.library.bringOver.review.kind.trip",
                  ),
                }))}
              />
            </SettingRow>
          )}
          {summary.reconnect.length > 0 && (
            <SettingRow
              label={t("settings.library.bringOver.reconnect", { count: summary.reconnect.length })}
              control={
                <Button size="sm" variant="secondary" onClick={() => navigate("/settings/integrations")}>
                  {t("settings.library.bringOver.openIntegrations")}
                </Button>
              }
            >
              <NameList
                label={t("settings.library.bringOver.reconnect", { count: summary.reconnect.length })}
                names={summary.reconnect.map((name) => ({ name }))}
              />
            </SettingRow>
          )}
          <SettingRow
            label={t("settings.library.bringOver.undoLabel")}
            description={t("settings.library.bringOver.undoDescription")}
            control={
              <Button size="sm" variant="secondary" loading={busy === "undo"} onClick={() => void undo(summary.added)}>
                {t("settings.library.bringOver.undo")}
              </Button>
            }
          />
          {reviewing && <MergeReview open onClose={() => setReviewing(false)} summary={summary} />}
        </>
      )}

      {done && status?.summary?.libraryInOtherAppData && (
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

      <BackupRows backups={backups} onChange={setBackups} />
    </SettingsGroup>
  );
}

/** Names in a bounded list; a filter once there are more than a handful. Long names wrap. */
function NameList({ names, label }: { names: { name: string; kind?: string }[]; label: string }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = q ? names.filter((n) => n.name.toLowerCase().includes(q)) : names;
  return (
    <>
      {names.length > FILTER_PAST && (
        <SearchInput
          size="sm"
          value={query}
          onChange={setQuery}
          placeholder={t("settings.library.bringOver.filterNames")}
          aria-label={t("settings.library.bringOver.filterNames")}
        />
      )}
      <ul aria-label={label} className="max-h-64 divide-y divide-line overflow-y-auto rounded-badge border border-line">
        {shown.map((n, i) => (
          <li key={`${n.kind ?? ""}:${n.name}:${i}`} className="flex items-baseline gap-2 px-3 py-1.5">
            <span className="min-w-0 flex-1 break-words text-callout text-ink">{n.name}</span>
            {n.kind && <span className="shrink-0 text-footnote text-muted">{n.kind}</span>}
          </li>
        ))}
        {shown.length === 0 && (
          <li className="px-3 py-1.5 text-callout text-muted">{t("settings.library.bringOver.noNames")}</li>
        )}
      </ul>
    </>
  );
}

const BLOCKED_KEYS = {
  updating: "settings.library.bringOver.blocked.updating",
  moving: "settings.library.bringOver.blocked.moving",
  newer: "settings.library.bringOver.blocked.newer",
  "older-database": "settings.library.bringOver.blocked.older",
  "no-room": "settings.library.bringOver.blocked.noRoom",
} as const;
// Blocks that end once Lifer opens its library.
const OPEN_LIFER = new Set(["updating", "moving", "older-database"]);

function blockedText(t: TFunction, found: BringOverFound): string {
  return t(BLOCKED_KEYS[found.blocked ?? "no-room"], { size: formatBytes(found.bytes) });
}

// The shell names backup folders "2026-12-25 Beaver before bring-over" (or "move back", with " (2)"
// for a second one that day); "other" is the other app's old copy.
const BACKUP_NAME = /^(\d{4})-(\d{2})-(\d{2}) (.+) before (bring-over|move back)(?: \(\d+\))?$/;

function backupLabel(t: TFunction, backup: LibraryBackup): string {
  if (backup.id === "other")
    return t("settings.library.bringOver.backup.other", { app: appBuild() === "beaver" ? "Lifer" : "Beaver" });
  const m = BACKUP_NAME.exec(backup.id);
  if (!m) return backup.label;
  const date = formatDate(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return t(
    m[5] === "move back"
      ? "settings.library.bringOver.backup.beforeMoveBack"
      : "settings.library.bringOver.backup.beforeBringOver",
    { app: m[4], date },
  );
}

// The bring-over time last toasted, so the toast shows once per bring-over.
const TOASTED_KEY = "beaver:broughtOverToasted";
const TOAST_WITHIN_S = 24 * 60 * 60;

/** Once the switch reloads the window onto the brought-over library: "Your Lifer library is here".
 *  A merge still running is followed in the background, with a toast when it finishes. */
export function BroughtOverToast() {
  const { t } = useTranslation();
  const toast = useToast();
  const navigate = useNavigate();
  useEffect(() => {
    if (!bringOverAvailable()) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const finished = () =>
      api
        .get("/library/merge")
        .then((m) => {
          if (!m.summary?.finishedAt) return;
          toast.show(t("settings.library.bringOver.mergeDone", { count: m.summary.added }), {
            tone: "success",
            actions: [
              { label: t("settings.library.bringOver.reviewButton"), onClick: () => navigate("/settings/library") },
            ],
          });
        })
        .catch(() => {});
    bringOver
      .status()
      .then((s) => {
        if (s.phase === "merging") {
          if (localStorage.getItem(TOASTED_KEY) !== "merging") {
            localStorage.setItem(TOASTED_KEY, "merging");
            toast.success(t("settings.library.bringOver.here"));
          }
          timer = setInterval(() => {
            bringOver
              .status()
              .then((next) => {
                if (next.phase === "merging") return;
                clearInterval(timer);
                if (next.phase !== "done") return;
                localStorage.setItem(TOASTED_KEY, String(next.summary?.broughtOverAt));
                void finished();
              })
              .catch(() => {});
          }, MERGE_POLL_MS);
          return;
        }
        const at = s.phase === "done" ? s.summary?.broughtOverAt : undefined;
        if (!at || localStorage.getItem(TOASTED_KEY) === String(at)) return;
        localStorage.setItem(TOASTED_KEY, String(at));
        if (Date.now() / 1000 - at < TOAST_WITHIN_S) toast.success(t("settings.library.bringOver.here"));
      })
      .catch(() => {});
    return () => clearInterval(timer);
    // Once per window load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
