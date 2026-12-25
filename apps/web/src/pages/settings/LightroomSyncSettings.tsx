// Keep in step with Lightroom Classic, for one catalogue already read: the switch (with a preview of
// the first write into Lightroom, nothing written until agreed), where each kind of keyword lives,
// keywords never read, and what the last reads changed, each batch with Undo. Desktop only.
import { useCallback, useContext, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, apiPath, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import Checkbox from "../../components/Checkbox";
import EmptyState from "../../components/EmptyState";
import FormMessage from "../../components/FormMessage";
import { useLightroomCatalog } from "../../components/LightroomFolders";
import Modal from "../../components/Modal";
import SearchInput from "../../components/SearchInput";
import SidePanel from "../../components/SidePanel";
import Switch from "../../components/Switch";
import TextField from "../../components/TextField";
import { ConfirmContext } from "../../hooks/useConfirm";
import { useDeploymentMode } from "../../hooks/useDeploymentMode";
import { useModes } from "../../hooks/useModes";
import { useToast } from "../../hooks/useToast";
import { errorMessage } from "../../lib/errorMessage";
import { formatList, formatRelativeTime, metaLine } from "../../lib/format";
import { SettingRow, SettingsGroup } from "./shared";

type Catalog = ApiResponse<"/lightroom/sync">["catalogs"][number];
type Summary = ApiResponse<"/lightroom/sync/summary">;
type Roots = Catalog["roots"];
type Kind = keyof Roots;

// Rows shown in the never-read list at once; a search narrows the rest.
const SHOWN = 200;
const POLL_MS = 2000;
// New events named per batch; the rest are counted.
const NAMED = 5;

const sameFile = (a: string, b: string) => a.replace(/\\/g, "/").toLowerCase() === b.replace(/\\/g, "/").toLowerCase();

/** The kinds whose mode is on: species with Wildlife, events outside it, teams and players with Sports. */
function visibleKinds(modes: readonly string[]): Kind[] {
  return [
    ...(modes.includes("wildlife") ? (["species"] as const) : []),
    ...(modes.some((m) => m !== "wildlife") ? (["event"] as const) : []),
    ...(modes.includes("sports") ? (["team", "player"] as const) : []),
    "place",
  ];
}

/** Settings rows for the catalogue at `path`, else the one last opened (in their own group when
 *  `group` titles one); nothing until it has been read. */
export default function LightroomSyncSettings({ path, group }: { path?: string; group?: string }) {
  const desktop = useDeploymentMode() === "desktop";
  const last = useLightroomCatalog();
  const file = path ?? last;
  return desktop && file ? <Rows file={file} group={group} /> : null;
}

function Rows({ file, group }: { file: string; group?: string }) {
  const { t } = useTranslation();
  // Read directly, so pages rendered without the provider (their tests) still mount; without it nothing turns on.
  const confirm = useContext(ConfirmContext);
  const toast = useToast();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [running, setRunning] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editingAlbums, setEditingAlbums] = useState(false);
  const [showSummary, setShowSummary] = useState(false);

  // Bumped to look again: after a change, and while a read or a choice is being applied.
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    let live = true;
    api
      .get("/lightroom/sync")
      .then(async (r) => {
        const found = r.catalogs.find((c) => sameFile(c.path, file)) ?? null;
        const s = found ? await api.get(apiPath("/lightroom/sync/summary", {}, { catalog: found.catalogUuid })) : null;
        if (!live) return;
        setCatalog(found);
        setRunning(r.running);
        setSummary(s);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [file, version]);
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(reload, POLL_MS);
    return () => clearTimeout(timer);
  }, [running, version, reload]);

  if (!catalog) return null;
  const uuid = catalog.catalogUuid;

  async function put(body: {
    keepInStep?: boolean;
    roots?: Roots;
    ignored?: string[];
    albums?: string[];
    albumSet?: string | null;
  }) {
    await api.put("/lightroom/sync", { catalogUuid: uuid, ...body });
    reload();
  }

  async function toggle(on: boolean) {
    setError(null);
    setSaving(true);
    try {
      if (on) {
        const p = await api.get(apiPath("/lightroom/sync/preview", {}, { catalog: uuid }));
        if (
          p.firstSync &&
          p.keywords > 0 &&
          !(await confirm?.({
            title: t("lightroom.sync.confirmTitle"),
            message: t("lightroom.sync.confirmMessage", { keywords: p.keywords, photos: p.photos }),
            confirmLabel: t("lightroom.sync.turnOn"),
          }))
        )
          return;
      }
      await put({ keepInStep: on });
    } catch (err) {
      setError(errorMessage(err, t("lightroom.sync.saveFailed")));
    } finally {
      setSaving(false);
    }
  }

  const waiting = !!summary?.paused || !!summary?.toLightroom;
  const rows = (
    <>
      <SettingRow
        label={t("lightroom.sync.label")}
        description={t("lightroom.sync.description")}
        control={
          <Switch
            label={t("lightroom.sync.label")}
            checked={catalog.keepInStep}
            disabled={saving}
            onChange={(on) => void toggle(on)}
          />
        }
      >
        {(waiting || (summary?.batches.length ?? 0) > 0 || summary?.error) && (
          <Button variant="link" size="sm" onClick={() => setShowSummary(true)}>
            {t(waiting ? "lightroom.sync.review" : "lightroom.sync.recent")}
          </Button>
        )}
        <FormMessage error={error} />
      </SettingRow>
      <SettingRow
        label={t("lightroom.sync.keywords")}
        description={t("lightroom.sync.keywordsDescription")}
        control={
          <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
            {t("lightroom.sync.choose")}
          </Button>
        }
      />
      <SettingRow
        label={t("lightroom.sync.albums")}
        description={t("lightroom.sync.albumsDescription", { count: catalog.albums.length })}
        control={
          <Button size="sm" variant="secondary" onClick={() => setEditingAlbums(true)}>
            {t("lightroom.sync.choose")}
          </Button>
        }
      />
      {editingAlbums && (
        <AlbumsDialog
          catalog={catalog}
          onClose={() => setEditingAlbums(false)}
          onSave={async (next) => {
            const before = { albums: catalog.albums, albumSet: catalog.albumSet };
            await put(next);
            setEditingAlbums(false);
            toast.show(t("lightroom.sync.saved"), {
              actions: [{ label: t("common.undo"), onClick: () => void put(before).catch(() => {}) }],
            });
          }}
        />
      )}
      {editing && (
        <KeywordsDialog
          catalog={catalog}
          onClose={() => setEditing(false)}
          onSave={async (next) => {
            const before = { roots: catalog.roots, ignored: catalog.ignored };
            await put(next);
            setEditing(false);
            toast.show(t("lightroom.sync.saved"), {
              actions: [{ label: t("common.undo"), onClick: () => void put(before).catch(() => {}) }],
            });
          }}
        />
      )}
      <SummaryPanel
        open={showSummary}
        uuid={uuid}
        summary={summary}
        running={running}
        onClose={() => setShowSummary(false)}
        onChanged={() => {
          setRunning(true);
          reload();
        }}
      />
    </>
  );
  return group ? <SettingsGroup title={group}>{rows}</SettingsGroup> : rows;
}

function KeywordsDialog({
  catalog,
  onClose,
  onSave,
}: {
  catalog: Catalog;
  onClose: () => void;
  onSave: (next: { roots: Roots; ignored: string[] }) => Promise<void>;
}) {
  const { t } = useTranslation();
  const listId = useId();
  const kinds = visibleKinds(useModes());
  const [roots, setRoots] = useState<Roots>(catalog.roots);
  const [ignored, setIgnored] = useState<ReadonlySet<string>>(new Set(catalog.ignored));
  const [keywords, setKeywords] = useState<{ uuid: string; path: string }[] | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.get(apiPath("/lightroom/sync/keywords", {}, { catalog: catalog.catalogUuid })).then(
      (r) => setKeywords(r.keywords),
      (err: unknown) => setFailed(err ?? new Error()),
    );
  }, [catalog.catalogUuid]);

  // Ignored first, so what's chosen is never lost past the shown rows.
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = (keywords ?? []).filter((k) => !q || k.path.toLowerCase().includes(q));
    return [...all.filter((k) => ignored.has(k.uuid)), ...all.filter((k) => !ignored.has(k.uuid))];
  }, [keywords, query, ignored]);

  const blank = kinds.some((k) => !roots[k].trim());
  async function save() {
    if (blank) return;
    setBusy(true);
    setError(null);
    try {
      const trimmed = Object.fromEntries(Object.entries(roots).map(([k, v]) => [k, v.trim()])) as Roots;
      await onSave({ roots: trimmed, ignored: [...ignored] });
    } catch (err) {
      setError(errorMessage(err, t("lightroom.sync.saveFailed")));
      setBusy(false);
    }
  }

  const label: Record<Kind, string> = {
    species: t("lightroom.sync.root.species"),
    event: t("lightroom.sync.root.event"),
    team: t("lightroom.sync.root.team"),
    player: t("lightroom.sync.root.player"),
    place: t("lightroom.sync.root.place"),
  };
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={t("lightroom.sync.keywords")}
      onSubmit={() => void save()}
      footer={
        <>
          <Button size="sm" variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button size="sm" type="submit" disabled={blank} loading={busy}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        <section className="space-y-3">
          <h3 className="text-headline text-ink">{t("lightroom.sync.rootsTitle")}</h3>
          {kinds.map((k) => (
            <label key={k} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-item">
              <span className="w-28 shrink-0 text-body text-ink">{label[k]}</span>
              <TextField
                value={roots[k]}
                maxLength={500}
                list={`${listId}-keywords`}
                className="w-full min-w-0 sm:flex-1"
                onChange={(e) => setRoots((r) => ({ ...r, [k]: e.target.value }))}
              />
            </label>
          ))}
          {/* The browser's own suggestion list: the catalogue's keywords, filtered as you type. */}
          <datalist id={`${listId}-keywords`}>
            {(keywords ?? []).map((k) => (
              <option key={k.uuid} value={k.path} />
            ))}
          </datalist>
        </section>
        <section className="space-y-3">
          <div>
            <h3 className="text-headline text-ink">{t("lightroom.sync.ignoredTitle")}</h3>
            <p className="text-subheadline text-muted">
              {t("lightroom.sync.ignoredDescription", { count: ignored.size })}
            </p>
          </div>
          {failed != null ? (
            <p className="text-callout text-muted">{errorMessage(failed, t("lightroom.sync.keywordsFailed"))}</p>
          ) : (
            keywords && (
              <>
                <SearchInput
                  value={query}
                  onChange={setQuery}
                  placeholder={t("lightroom.sync.search")}
                  aria-label={t("lightroom.sync.search")}
                />
                {matches.length === 0 ? (
                  <p className="text-callout text-muted">
                    {t(query ? "lightroom.sync.noMatch" : "lightroom.sync.noKeywords")}
                  </p>
                ) : (
                  <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-panel border border-line">
                    {matches.slice(0, SHOWN).map((k) => (
                      <li key={k.uuid} className="px-panel py-2">
                        <Checkbox
                          checked={ignored.has(k.uuid)}
                          labelClassName="wrap-anywhere"
                          onChange={(on) =>
                            setIgnored((prev) => {
                              const next = new Set(prev);
                              if (on) next.add(k.uuid);
                              else next.delete(k.uuid);
                              return next;
                            })
                          }
                        >
                          {k.path}
                        </Checkbox>
                      </li>
                    ))}
                  </ul>
                )}
                {matches.length > SHOWN && (
                  <p className="text-footnote text-muted">
                    {t("lightroom.sync.more", { shown: SHOWN, total: matches.length })}
                  </p>
                )}
              </>
            )
          )}
        </section>
        <FormMessage error={error} />
      </div>
    </Modal>
  );
}

/** The albums kept as collections in Lightroom, inside one collection set the person can rename. */
function AlbumsDialog({
  catalog,
  onClose,
  onSave,
}: {
  catalog: Catalog;
  onClose: () => void;
  onSave: (next: { albums: string[]; albumSet: string | null }) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [albums, setAlbums] = useState<{ id: string; name: string; captureCount: number }[] | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set(catalog.albums));
  const [set, setSet] = useState(catalog.albumSet ?? "");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Smart albums have no members of their own to keep in step, so only hand-picked ones are listed.
  useEffect(() => {
    api.get(apiPath("/albums", {}, { handPicked: "true" })).then(
      (r) => setAlbums(r.albums),
      (err: unknown) => setFailed(err ?? new Error()),
    );
  }, []);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = (albums ?? []).filter((a) => !q || a.name.toLowerCase().includes(q));
    return [...all.filter((a) => picked.has(a.id)), ...all.filter((a) => !picked.has(a.id))];
  }, [albums, query, picked]);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await onSave({ albums: [...picked], albumSet: set.trim() || null });
    } catch (err) {
      setError(errorMessage(err, t("lightroom.sync.saveFailed")));
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={t("lightroom.sync.albums")}
      onSubmit={() => void save()}
      footer={
        <>
          <Button size="sm" variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button size="sm" type="submit" loading={busy}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        <label className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-item">
          <span className="shrink-0 text-body text-ink">{t("lightroom.sync.albumSet")}</span>
          <TextField
            value={set}
            maxLength={200}
            placeholder={t("lightroom.sync.albumSetDefault")}
            className="w-full min-w-0 sm:flex-1"
            onChange={(e) => setSet(e.target.value)}
          />
        </label>
        {failed != null ? (
          <p className="text-callout text-muted">{errorMessage(failed, t("lightroom.sync.albumsFailed"))}</p>
        ) : (
          albums && (
            <section className="space-y-3">
              <SearchInput
                value={query}
                onChange={setQuery}
                placeholder={t("lightroom.sync.searchAlbums")}
                aria-label={t("lightroom.sync.searchAlbums")}
              />
              {matches.length === 0 ? (
                <p className="text-callout text-muted">
                  {t(query ? "lightroom.sync.noMatch" : "lightroom.sync.noAlbums")}
                </p>
              ) : (
                <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-panel border border-line">
                  {matches.slice(0, SHOWN).map((a) => (
                    <li key={a.id} className="px-panel py-2">
                      <Checkbox
                        checked={picked.has(a.id)}
                        labelClassName="wrap-anywhere"
                        onChange={(on) =>
                          setPicked((prev) => {
                            const next = new Set(prev);
                            if (on) next.add(a.id);
                            else next.delete(a.id);
                            return next;
                          })
                        }
                      >
                        <span>
                          {a.name}{" "}
                          <span className="whitespace-nowrap text-muted">
                            {t("lightroom.sync.albumPhotos", { count: a.captureCount })}
                          </span>
                        </span>
                      </Checkbox>
                    </li>
                  ))}
                </ul>
              )}
              {matches.length > SHOWN && (
                <p className="text-footnote text-muted">
                  {t("lightroom.sync.more", { shown: SHOWN, total: matches.length })}
                </p>
              )}
            </section>
          )
        )}
        <FormMessage error={error} />
      </div>
    </Modal>
  );
}

function SummaryPanel({
  open,
  uuid,
  summary,
  running,
  onClose,
  onChanged,
}: {
  open: boolean;
  uuid: string;
  summary: Summary | null;
  running: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  async function act(key: string, run: () => Promise<unknown>, done: string) {
    setBusy(key);
    try {
      await run();
      toast.success(done);
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err, t("lightroom.sync.actionFailed")));
    } finally {
      setBusy(null);
    }
  }
  const settle = (toLightroom: boolean, apply: boolean) =>
    act(
      `${toLightroom}-${apply}`,
      () => api.post("/lightroom/sync/paused", { catalogUuid: uuid, apply, toLightroom }),
      t(apply ? "lightroom.sync.applied" : "lightroom.sync.skipped"),
    );
  const choice = (toLightroom: boolean) => (
    <div className="flex gap-2">
      <Button
        size="sm"
        variant="secondary"
        disabled={running || busy !== null}
        loading={busy === `${toLightroom}-false`}
        onClick={() => void settle(toLightroom, false)}
      >
        {t("lightroom.sync.skip")}
      </Button>
      <Button
        size="sm"
        disabled={running || busy !== null}
        loading={busy === `${toLightroom}-true`}
        onClick={() => void settle(toLightroom, true)}
      >
        {t("lightroom.sync.apply")}
      </Button>
    </div>
  );

  const empty = summary && !summary.paused && !summary.toLightroom && summary.batches.length === 0 && !summary.error;
  return (
    <SidePanel open={open} onClose={onClose} title={t("lightroom.sync.summaryTitle")}>
      <div className="space-y-4">
        {summary?.error && <FormMessage error={t("lightroom.sync.readFailed")} />}
        {summary?.paused && (
          <div className="space-y-2 rounded-panel border border-line p-panel">
            <p className="text-body text-ink">
              {t("lightroom.sync.pausedFrom", { removals: summary.paused.removals, photos: summary.paused.photos })}
            </p>
            {summary.paused.merges.length > 0 && (
              <ul className="space-y-1 text-subheadline text-muted">
                {summary.paused.merges.map((m) => (
                  <li key={`${m.from}>${m.into}`} className="wrap-anywhere">
                    {t("lightroom.sync.merge", { from: m.from, into: m.into })}
                  </li>
                ))}
              </ul>
            )}
            {choice(false)}
          </div>
        )}
        {summary?.toLightroom && (
          <div className="space-y-2 rounded-panel border border-line p-panel">
            <p className="text-body text-ink">
              {t("lightroom.sync.pausedTo", { removals: summary.toLightroom.removals })}
            </p>
            {choice(true)}
          </div>
        )}
        {empty && <EmptyState compact title={t("lightroom.sync.nothingYet")} />}
        {summary && summary.batches.length > 0 && (
          <ul className="divide-y divide-line">
            {summary.batches.map((b) => (
              <li key={b.batch} className="space-y-1 py-3">
                <div className="flex items-start justify-between gap-item">
                  <div className="min-w-0">
                    <p className="text-body text-ink">{t("lightroom.sync.batchPhotos", { count: b.photos })}</p>
                    <p className="text-subheadline text-muted">
                      {metaLine([
                        formatRelativeTime(b.at),
                        b.tagsAdded > 0 && t("lightroom.sync.tagsAdded", { count: b.tagsAdded }),
                        b.tagsRemoved > 0 && t("lightroom.sync.tagsRemoved", { count: b.tagsRemoved }),
                        b.species > 0 && t("lightroom.sync.species", { count: b.species }),
                        b.events > 0 && t("lightroom.sync.events", { count: b.events }),
                      ])}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={running || busy !== null}
                    loading={busy === b.batch}
                    onClick={() =>
                      void act(
                        b.batch,
                        () => api.post("/lightroom/sync/undo", { batch: b.batch }),
                        t("lightroom.sync.undone"),
                      )
                    }
                  >
                    {t("common.undo")}
                  </Button>
                </div>
                {b.newEvents.length > 0 && (
                  <p className="text-subheadline text-muted wrap-anywhere">
                    {t("lightroom.sync.newEvents", {
                      count: b.newEvents.length,
                      names: formatList([
                        ...b.newEvents.slice(0, NAMED).map((e) => e.name),
                        ...(b.newEvents.length > NAMED
                          ? [t("lightroom.sync.moreEvents", { count: b.newEvents.length - NAMED })]
                          : []),
                      ]),
                    })}
                  </p>
                )}
                {b.twoEvents.map((p) => (
                  <p key={p.captureId} className="text-subheadline text-muted wrap-anywhere">
                    {t("lightroom.sync.twoEvents", { kept: p.kept, dropped: formatList(p.dropped) })}
                  </p>
                ))}
              </li>
            ))}
          </ul>
        )}
      </div>
    </SidePanel>
  );
}
