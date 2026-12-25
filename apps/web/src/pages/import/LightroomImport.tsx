import { useCallback, useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";
import type { JobStatus } from "@lifer/shared";
import { api, apiPath } from "../../api/client";
import Button from "../../components/Button";
import { FilingOffer } from "../../components/FilingSummary";
import FolderList from "../../components/FolderList";
import FormMessage from "../../components/FormMessage";
import JobProgress from "../../components/JobProgress";
import LightroomPluginRow from "../../components/LightroomPluginRow";
import PageHeader from "../../components/PageHeader";
import Switch from "../../components/Switch";
import { useDeploymentMode } from "../../hooks/useDeploymentMode";
import { useJobPoll } from "../../hooks/useJobPoll";
import { useLatest } from "../../hooks/useLatest";
import { useLightroomScopeSave } from "../../hooks/useLightroomScopeSave";
import { errorMessage } from "../../lib/errorMessage";
import { formatList, formatNumber, metaLine } from "../../lib/format";
import { pickFolderNative } from "../../lib/pickFolderNative";
import { storedLastRegionId } from "../collection/useCollectionData";
import { showSetupImport } from "../../lib/setupImport";
import LightroomSyncSettings from "../settings/LightroomSyncSettings";
import { SettingRow, SettingsGroup } from "../settings/shared";
import { OPEN_LEFT_OUT } from "../settings/SetAsideReview";
import LightroomInBoth, { type InBothPreview } from "./LightroomInBoth";
import LightroomScope, { type CatalogTree, type Scope } from "./LightroomScope";

type Group = "ratings" | "flags" | "keywords" | "locations" | "albums" | "smartAlbums";

interface GroupPreview {
  group: Group;
  total: number;
  willChange: number;
  conflicts: number;
  samples: string[];
}

interface Preview {
  total: number;
  matched: number;
  inBoth: InBothPreview;
  notInLifer: number;
  addFolders: string[];
  /** Of addFolders, those on a drive that isn't connected. */
  offlineFolders: string[];
  noWildlife: number;
  needSpecies: number;
  needSpeciesFolders: string[];
  groups: GroupPreview[];
  unmapped: { kind: string; name: string; reason: string }[];
  leftOut: { labels: number; captions: number };
  holds: { folders: number; ratings: number; flags: number; keywords: number; locations: number; albums: number };
}

type ReadStatus = JobStatus<{ path: string; preview: Preview }>;
type ApplyStatus = JobStatus<{ photos: number; albums: number }>;

const WHOLE: Scope = { folders: [], subfolders: true, collections: [] };
const isWhole = (s: Scope) => s.folders.length === 0 && s.collections.length === 0;

// The most unmapped collections listed; the rest are counted.
const UNMAPPED_SHOWN = 8;
// The filing check reads at most this many folders (POST /settings/filing-rules/detect).
const DETECT_MAX = 20;

/** Reads a Lightroom Classic catalogue and shows what it holds. Photos not in Lifer yet import where
 *  they are, and their marks follow by themselves; with every photo already in, the user picks
 *  which marks to bring over. Desktop only: the catalogue is a file on this computer. */
export default function LightroomImport() {
  const { t } = useTranslation();
  const mode = useDeploymentMode();
  const [path, setPath] = useState<string | null>(null);
  const shownPath = useRef<string | null>(null);
  const [tree, setTree] = useState<CatalogTree | null>(null);
  const [scope, setScope] = useState<Scope>(WHOLE);
  const [editingScope, setEditingScope] = useState(false);
  const [off, setOff] = useState<ReadonlySet<Group>>(new Set());
  const [lightroomWins, setLightroomWins] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const [matching, setMatching] = useState(false);
  const [undone, setUndone] = useState(false);
  const [undoing, setUndoing] = useState(false);
  // What "Undo import" would undo for this catalogue; kept on disk, so it is still there after a restart.
  const [last, setLast] = useState<{ photos: number; albums: number } | null>(null);
  const loadLast = useCallback(async () => {
    if (!path) return setLast(null);
    await api
      .get(apiPath("/lightroom/undo", {}, { path }))
      .then((r) => setLast(r.last))
      .catch(() => {});
  }, [path]);
  // Photos importing, with their marks still to follow; kept on the server, so leaving is fine.
  const [waiting, setWaiting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [filingDone, setFilingDone] = useState(false);
  useEffect(() => {
    if (mode !== "desktop") return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () =>
      api
        .get("/lightroom/import-all")
        .then((r) => {
          if (!live) return;
          // After a reload mid-import, the page picks up the catalogue it's importing.
          if (r.waiting && r.path && shownPath.current === null) openCatalog(r.path);
          setWaiting(r.waiting);
          if (r.waiting) timer = setTimeout(look, 3000);
          else void loadLast();
        })
        .catch(() => {});
    void look();
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- openCatalog only sets state; it isn't a reason to look again
  }, [mode, waiting, loadLast]);
  // A re-read after fixing photos in both keeps the page as it was until the new preview lands.
  const [stale, setStale] = useState<Preview | null>(null);
  const rereadAfter = useRef(false);
  const read = useJobPoll<ReadStatus>("/lightroom/preview", {
    intervalMs: 1000,
    enabled: path !== null,
    onFinish: (s) => {
      setStale(null);
      // A folder choice saved (or undone) mid-read: read again with it.
      if (rereadAfter.current && shownPath.current) void read.start("/lightroom/preview", { path: shownPath.current });
      rereadAfter.current = false;
      // Straight on to matching the photos the import couldn't name.
      const fresh = s.result?.preview;
      if (matchAfterRead.current && fresh && fresh.needSpecies > 0) void matchSpecies(fresh.needSpeciesFolders);
      matchAfterRead.current = false;
    },
  });
  // Once the photos and their marks are in, the summary reads them as in Lifer.
  const wasWaiting = useRef(false);
  const matchAfterRead = useRef(false);
  useEffect(() => {
    if (wasWaiting.current && !waiting && path) {
      matchAfterRead.current = true;
      void read.start("/lightroom/preview", { path });
    }
    wasWaiting.current = waiting;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the import finishes
  }, [waiting]);
  const apply = useJobPoll<ApplyStatus>("/lightroom/apply", {
    intervalMs: 1000,
    // Watched while marks are to follow an import, so their progress and Undo show here too.
    idleIntervalMs: waiting ? 2000 : null,
    enabled: mode === "desktop",
    onFinish: () => void loadLast(),
  });
  const preview = (read.status?.result?.path === path ? read.status.result.preview : null) ?? stale;
  const applied = apply.status?.result ?? null;

  const groupLabel: Record<Group, string> = {
    ratings: t("lightroom.group.ratings"),
    flags: t("lightroom.group.flags"),
    keywords: t("lightroom.group.keywords"),
    locations: t("lightroom.group.locations"),
    albums: t("lightroom.group.albums"),
    smartAlbums: t("lightroom.group.smartAlbums"),
  };
  const phases = {
    reading: { label: t("lightroom.reading"), progress: "none" as const },
    checking: { label: t("lightroom.inBoth.checking"), progress: "count" as const },
    applying: { label: t("lightroom.applying"), progress: "count" as const },
  };

  function openCatalog(chosen: string) {
    setPath(chosen);
    shownPath.current = chosen;
    setTree(null);
    setScope(WHOLE);
    setEditingScope(false);
    setOff(new Set());
    setUndone(false);
    setFilingDone(false);
    // The folder and collection list loads beside the preview, which reads with the remembered scope.
    void api
      .post("/lightroom/tree", { path: chosen })
      .then((r) => {
        if (shownPath.current !== chosen) return;
        setTree(r);
        setScope(r.scope ?? WHOLE);
      })
      .catch((err) => setError(errorMessage(err, t("lightroom.treeFailed"))));
  }

  async function choose() {
    setError(null);
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const chosen = await open({ filters: [{ name: t("lightroom.fileKind"), extensions: ["lrcat"] }] });
      if (typeof chosen !== "string") return;
      openCatalog(chosen);
      await read.start("/lightroom/preview", { path: chosen });
    } catch (err) {
      setError(errorMessage(err, t("lightroom.chooseFailed")));
    }
  }

  // Saved like Review's and Settings' pickers, with Undo; the catalogue is read again either way.
  // Undo runs long after the render that saved: it reads the read's state now, not then.
  const latestRead = useLatest(read);
  const saveScope = useLightroomScopeSave((saved, now) => {
    // An Undo after another catalogue was opened changes only the one it was for, on the server.
    if (saved !== shownPath.current) return;
    setScope(now);
    setOff(new Set());
    const current = latestRead.current;
    if (current.status?.running || current.starting) rereadAfter.current = true;
    else void current.start("/lightroom/preview", { path: saved });
  });

  async function changeScope(next: Scope) {
    if (!path) return;
    setEditingScope(false);
    await saveScope(path, scope, next);
  }

  async function startApply() {
    if (!path || !preview) return;
    setUndone(false);
    await apply.start("/lightroom/apply", {
      path,
      groups: preview.groups.filter((g) => !off.has(g.group)).map((g) => g.group),
      lightroomWins,
    });
  }

  async function importAll() {
    if (!path || !preview) return;
    setImporting(true);
    setError(null);
    setUndone(false);
    try {
      await api.post("/lightroom/import-all", { path, folders: preview.addFolders.filter((f) => !offline.has(f)) });
      setWaiting(true);
      showSetupImport();
    } catch (err) {
      setError(errorMessage(err, t("lightroom.bring.failed")));
    } finally {
      setImporting(false);
    }
  }

  // Photos a folder import couldn't name: their folders import again from the Import page, where
  // each new photo is a row with Lifer's suggestion to confirm. Photos already in Lifer are skipped.
  async function matchSpecies(folders = preview?.needSpeciesFolders ?? []) {
    setMatching(true);
    setError(null);
    let started = false;
    let failed: unknown = null;
    // A folder on a drive that isn't connected is skipped; the others still open.
    for (const folder of folders)
      try {
        // The Import page's region, which its suggestions need for photos with no GPS.
        await api.post("/imports/jobs/folder", { path: folder, regionId: storedLastRegionId(), scope: "import" });
        started = true;
      } catch (err) {
        failed = err;
      }
    if (started) navigate("/import");
    else {
      setError(errorMessage(failed, t("lightroom.needSpecies.failed")));
      setMatching(false);
    }
  }

  // A folder that isn't where the catalogue says (another drive letter, another computer): picked
  // where it is now, remembered for this catalogue, and the catalogue read again.
  async function findFolder(from: string) {
    if (!path || !preview) return;
    const to = await pickFolderNative();
    if (!to) return;
    setError(null);
    try {
      await api.post("/lightroom/moved-folder", { path, from, to });
      setStale(preview);
      void read.start("/lightroom/preview", { path });
    } catch (err) {
      setError(errorMessage(err, t("lightroom.bring.findFailed")));
    }
  }

  async function undo() {
    if (!path) return;
    setUndoing(true);
    try {
      await api.post("/lightroom/undo", { path });
      setUndone(true);
      setLast(null);
    } catch (err) {
      setError(errorMessage(err, t("lightroom.undoFailed")));
    } finally {
      setUndoing(false);
    }
  }

  const toggle = (group: Group, on: boolean) =>
    setOff((prev) => {
      const next = new Set(prev);
      if (on) next.delete(group);
      else next.add(group);
      return next;
    });
  const shownGroups = preview?.groups.filter((g) => g.total > 0) ?? [];
  const hasConflicts = shownGroups.some((g) => g.conflicts > 0);
  const anyOn = shownGroups.some((g) => !off.has(g.group));
  const running = apply.status?.running ?? false;
  const reading = read.status?.running ?? false;
  const busy = running || waiting;
  const scopeSummary = isWhole(scope)
    ? t("lightroom.scope.whole")
    : [
        scope.folders.length > 0 && t("lightroom.scope.folders", { count: scope.folders.length }),
        scope.collections.length > 0 && t("lightroom.scope.collections", { count: scope.collections.length }),
      ]
        .filter(Boolean)
        .join(", ");
  const offline = new Set(preview?.offlineFolders);
  const firstMissing = preview?.addFolders.find((f) => offline.has(f)) ?? "";
  const detectFolders = (preview?.addFolders ?? []).filter((f) => !offline.has(f)).slice(0, DETECT_MAX);
  const holds = preview?.holds;
  const marks =
    holds &&
    metaLine([
      holds.ratings > 0 && t("lightroom.summary.rated", { count: holds.ratings }),
      holds.flags > 0 && t("lightroom.summary.flagged", { count: holds.flags }),
      holds.keywords > 0 && t("lightroom.summary.keywords", { count: holds.keywords }),
      holds.locations > 0 && t("lightroom.summary.places", { count: holds.locations }),
      holds.albums > 0 && t("lightroom.summary.collections", { count: holds.albums }),
    ]);
  const readError = read.status?.error ? errorMessage(read.status.error, t("lightroom.chooseFailed")) : null;
  const applyError = apply.status?.error ? errorMessage(apply.status.error, t("lightroom.applyFailed")) : null;

  if (mode === "server")
    return (
      <div className="flex-1 bg-canvas">
        <PageHeader sticky title={t("lightroom.title")} backFallbackTo="/import" />
        <main className="mx-auto max-w-3xl p-page">
          <p className="text-subheadline text-muted">{t("lightroom.desktopOnly")}</p>
        </main>
      </div>
    );

  return (
    <div className="flex-1 bg-canvas">
      {/* Full width above the reading column, as on every other page (ux-rules C8). */}
      <PageHeader sticky title={t("lightroom.title")} backFallbackTo="/import">
        <p className="mt-1 max-w-2xl text-subheadline text-muted">{t("lightroom.intro")}</p>
      </PageHeader>
      <main className="mx-auto max-w-3xl space-y-6 p-page">
        <SettingsGroup title={t("lightroom.catalogue")}>
          <SettingRow
            label={path ? (path.split(/[\\/]/).pop() ?? path) : t("lightroom.noneChosen")}
            description={path ? <span className="break-all">{path}</span> : t("lightroom.readOnly")}
            control={
              <Button variant={path ? "secondary" : "primary"} onClick={() => void choose()} disabled={reading || busy}>
                {path ? t("lightroom.change") : t("lightroom.choose")}
              </Button>
            }
          >
            {/* Why the button waits, when the section below that says so isn't showing. */}
            {waiting && !(preview && preview.notInLifer > 0) && (
              <p className="text-footnote text-muted">{t("lightroom.bring.importing")}</p>
            )}
          </SettingRow>
          {path && (
            <SettingRow
              label={t("lightroom.scope.title")}
              description={scopeSummary}
              control={
                !editingScope && (
                  <Button variant="secondary" onClick={() => setEditingScope(true)} disabled={!tree || reading || busy}>
                    {t("lightroom.scope.change")}
                  </Button>
                )
              }
            >
              {editingScope && tree && (
                <LightroomScope
                  tree={tree}
                  scope={scope}
                  onDone={(next) => void changeScope(next)}
                  onCancel={() => setEditingScope(false)}
                />
              )}
            </SettingRow>
          )}
        </SettingsGroup>
        <JobProgress status={read.status} phases={phases} error={read.actionError} />
        <FormMessage error={error ?? apply.actionError ?? readError} />

        {preview && !reading && (
          <SettingsGroup title={t("lightroom.summary.title")}>
            <SettingRow
              label={
                preview.total === 0
                  ? t("lightroom.summary.empty", { scoped: String(!isWhole(scope)) })
                  : t("lightroom.summary.photos", { count: preview.total, folders: holds?.folders ?? 0 })
              }
              description={
                preview.total === 0
                  ? undefined
                  : metaLine([
                      marks || t("lightroom.summary.noMarks"),
                      // With all of them in Lifer, the group below says so.
                      preview.matched > 0 &&
                        preview.notInLifer > 0 &&
                        t("lightroom.summary.inLifer", { count: preview.matched }),
                    ])
              }
            />
          </SettingsGroup>
        )}

        {/* Mounted once a read has made the catalogue's sync row; the switch writes nothing until agreed. */}
        {preview && !reading && path && <LightroomSyncSettings path={path} group={t("lightroom.sync.title")} />}

        {preview && preview.needSpecies > 0 && (
          <SettingsGroup title={t("lightroom.needSpecies.title")}>
            <SettingRow
              label={t("lightroom.needSpecies.label", { count: preview.needSpecies })}
              description={t("lightroom.needSpecies.description", { count: preview.needSpecies })}
              control={
                <Button onClick={() => void matchSpecies()} loading={matching} disabled={busy || reading}>
                  {t("lightroom.needSpecies.button")}
                </Button>
              }
            />
          </SettingsGroup>
        )}

        {preview && preview.notInLifer > 0 && (
          <>
            <SettingsGroup title={t("lightroom.bring.title")}>
              {offline.size > 0 && (
                // Said first, as the step to take: the import can't read photos it can't find.
                <SettingRow
                  label={t("lightroom.bring.missing", { count: offline.size })}
                  description={t("lightroom.bring.missingHelp", {
                    folder: firstMissing
                      .replace(/[\\/]+$/, "")
                      .split(/[\\/]/)
                      .pop(),
                  })}
                  control={
                    <Button onClick={() => void findFolder(firstMissing)} disabled={busy}>
                      {t("lightroom.bring.find")}
                    </Button>
                  }
                />
              )}
              <SettingRow
                label={t("lightroom.bring.label")}
                description={waiting ? t("lightroom.bring.importing") : t("lightroom.bring.marksFollow")}
                control={
                  <Button
                    variant={offline.size > 0 ? "secondary" : undefined}
                    onClick={() => void importAll()}
                    loading={importing}
                    disabled={busy || reading || offline.size === preview.addFolders.length}
                  >
                    {t("lightroom.bring.button", { count: preview.notInLifer })}
                  </Button>
                }
              />
              <SettingRow
                label={t("lightroom.bring.folders", { count: preview.addFolders.length })}
                description={t("lightroom.bring.inPlace")}
              >
                <FolderList
                  label={t("lightroom.bring.folders", { count: preview.addFolders.length })}
                  folders={preview.addFolders.map((f) => ({ path: f, available: !offline.has(f) }))}
                  renderControl={(f) =>
                    // One missing folder has its button in the row above.
                    f.available === false &&
                    offline.size > 1 && (
                      <Button size="sm" variant="secondary" onClick={() => void findFolder(f.path)} disabled={busy}>
                        {t("lightroom.bring.find")}
                      </Button>
                    )
                  }
                />
              </SettingRow>
            </SettingsGroup>
            {/* How they're filed, offered to keep for new photos; it never holds up the import. */}
            {detectFolders.length > 0 && !filingDone && (
              <FilingOffer key={detectFolders.join("\n")} folders={detectFolders} onDone={() => setFilingDone(true)} />
            )}
          </>
        )}

        {preview && preview.notInLifer === 0 && preview.total > 0 && (
          <>
            <LightroomInBoth
              path={path!}
              inBoth={preview.inBoth}
              busy={reading || running}
              onChanged={() => {
                setStale(preview);
                void read.start("/lightroom/preview", { path });
              }}
            />
            {/* With nothing to bring over, the summary above already says so. */}
            {shownGroups.length > 0 && (
              <SettingsGroup title={t("lightroom.changes")}>
                {shownGroups.map((g) => (
                  <SettingRow
                    key={g.group}
                    label={groupLabel[g.group]}
                    description={t("lightroom.groupCounts", {
                      total: g.total,
                      change: formatNumber(g.willChange),
                      conflicts: g.conflicts,
                    })}
                    control={
                      <Switch
                        label={groupLabel[g.group]}
                        checked={!off.has(g.group)}
                        disabled={running}
                        onChange={(on) => toggle(g.group, on)}
                      />
                    }
                  >
                    {g.samples.length > 0 && (
                      <p className="truncate text-footnote text-muted">{g.samples.join(" · ")}</p>
                    )}
                  </SettingRow>
                ))}
                {hasConflicts && (
                  <SettingRow
                    label={t("lightroom.wins")}
                    description={t("lightroom.winsDescription")}
                    control={
                      <Switch
                        label={t("lightroom.wins")}
                        checked={lightroomWins}
                        disabled={running}
                        onChange={setLightroomWins}
                      />
                    }
                  />
                )}
              </SettingsGroup>
            )}
            {(preview.leftOut.labels > 0 || preview.leftOut.captions > 0) && (
              <p className="text-footnote text-muted">
                {t("lightroom.leftOut", { labels: preview.leftOut.labels, captions: preview.leftOut.captions })}
              </p>
            )}
          </>
        )}

        {preview && preview.unmapped.length > 0 && (
          // Nothing to do about these, so a line rather than a section.
          <p className="break-words text-footnote text-muted">
            {t("lightroom.unmapped", {
              names: formatList([
                ...preview.unmapped.slice(0, UNMAPPED_SHOWN).map((u) => u.name),
                ...(preview.unmapped.length > UNMAPPED_SHOWN
                  ? [t("lightroom.unmappedMore", { count: preview.unmapped.length - UNMAPPED_SHOWN })]
                  : []),
              ]),
            })}
          </p>
        )}
        {preview && preview.noWildlife > 0 && (
          <p className="text-footnote text-muted">
            <Trans
              i18nKey="lightroom.noWildlife"
              values={{ count: preview.noWildlife }}
              components={{
                a: (
                  <Link
                    to="/settings/library"
                    state={{ [OPEN_LEFT_OUT]: "notWildlife" }}
                    className="text-accent underline"
                  />
                ),
              }}
            />
          </p>
        )}

        {/* The last import's outcome and Undo, also after leaving and coming back. */}
        <JobProgress status={apply.status} phases={phases} />
        <FormMessage error={applyError} />
        {applied && !running && !undone && !applyError && (
          <FormMessage
            success={t("lightroom.done", { photos: formatNumber(applied.photos), albums: applied.albums })}
          />
        )}
        {undone && <FormMessage success={t("lightroom.undone")} />}
        {((preview && preview.notInLifer === 0 && shownGroups.length > 0) || (last && !busy)) && (
          <div className="flex items-center gap-2">
            {preview && preview.notInLifer === 0 && shownGroups.length > 0 && (
              <Button onClick={() => void startApply()} disabled={!anyOn || busy} loading={apply.starting}>
                {t("lightroom.apply")}
              </Button>
            )}
            {last && !busy && (
              <Button variant="secondary" onClick={() => void undo()} loading={undoing}>
                {t("lightroom.undo", { photos: formatNumber(last.photos), albums: last.albums })}
              </Button>
            )}
          </div>
        )}

        <LightroomPluginRow group={t("lightroom.plugin.title")} />
      </main>
    </div>
  );
}
