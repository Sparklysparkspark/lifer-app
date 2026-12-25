// The panel behind a Publish destination: add one, or change its rules. Changes to an existing
// destination save as they're made; the first send waits for a preview the user accepts.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import {
  DEFAULT_PUBLISH_RULE,
  type DestinationKind,
  type Mode,
  type PublishCountKey,
  type PublishRule,
} from "@lifer/shared";
import { api, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import Checkbox from "../../components/Checkbox";
import { FolderBrowser } from "../../components/FolderPicker";
import FolderPath from "../../components/FolderPath";
import FormMessage from "../../components/FormMessage";
import JobProgress from "../../components/JobProgress";
import SearchInput from "../../components/SearchInput";
import SegmentedControl from "../../components/SegmentedControl";
import Select from "../../components/Select";
import SidePanel from "../../components/SidePanel";
import Switch from "../../components/Switch";
import TextField from "../../components/TextField";
import { useDeploymentMode } from "../../hooks/useDeploymentMode";
import { useConfirm } from "../../hooks/useConfirm";
import { useJobPoll } from "../../hooks/useJobPoll";
import { useModes } from "../../hooks/useModes";
import { errorMessage } from "../../lib/errorMessage";
import { formatBytes, formatNumber } from "../../lib/format";
import { pickFolderNative } from "../../lib/pickFolderNative";
import { isMac } from "../../lib/platform";
import ImmichLinkForm from "./ImmichLinkForm";
import type { Destination, PublishStatus } from "./PublishSettings";

type Album = ApiResponse<"/albums">["albums"][number];
type Layout = "library" | "flat";

// Album lists can hold thousands; the list shows this many at a time and search narrows it.
const ALBUMS_SHOWN = 100;

const KIND_PATHS: Record<DestinationKind, string> = {
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  immich: "M7 18a4 4 0 0 1-.5-8A5.5 5.5 0 0 1 17 8.5 4 4 0 0 1 17 18z",
  applePhotos: "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm0 11 4-4 4 4 3-3 4 4",
};

export function KindIcon({ kind }: { kind: DestinationKind }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4 w-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={KIND_PATHS[kind]} />
    </svg>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="text-headline font-semibold text-ink">{title}</h3>
      {children}
    </section>
  );
}

function ToggleRow({
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-ink">{label}</p>
        {description && <p className="mt-0.5 break-words text-subheadline text-muted">{description}</p>}
      </div>
      <Switch label={label} checked={checked} onChange={onChange} disabled={disabled} />
    </div>
  );
}

interface Props {
  open: boolean;
  /** The destination being changed; null while adding one. */
  dest: Destination | null;
  onClose: () => void;
  onSaved: (d: Destination) => void;
  onCreated: (d: Destination) => void;
  onRemoved: () => void;
}

export default function PublishDestinationPanel({ open, dest, onClose, onSaved, onCreated, onRemoved }: Props) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const deployment = useDeploymentMode();
  const enabledModes = useModes();
  const applePhotos = isMac && deployment === "desktop";
  const existing = dest != null;

  const [kind, setKind] = useState<DestinationKind>(dest?.kind ?? "folder");
  const [name, setName] = useState(dest?.name ?? "");
  const [path, setPath] = useState(dest?.config.path ?? "");
  const [layout, setLayout] = useState<Layout>(dest?.config.layout ?? "library");
  const [albumsInImmich, setAlbumsInImmich] = useState(dest?.config.albums ?? true);
  const [rule, setRule] = useState<PublishRule>(dest?.rule ?? { ...DEFAULT_PUBLISH_RULE, albumIds: [] });
  const [hideSensitive, setHideSensitive] = useState(dest?.hideSensitive ?? true);
  const [retire, setRetire] = useState(dest?.retireReplaced ?? false);
  const [paused, setPaused] = useState(dest?.paused ?? false);
  const [browsing, setBrowsing] = useState(false);
  const [picking, setPicking] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What the last preview counted; any change to the rules makes it stale.
  const [checked, setChecked] = useState<PublishStatus["counts"] | null>(null);
  // Null while unknown: a status call that fails says nothing about the link.
  const [immichLinked, setImmichLinked] = useState<boolean | null>(null);
  const [immichError, setImmichError] = useState<string | null>(null);
  const [immichTry, setImmichTry] = useState(0);

  useEffect(() => {
    if (existing || kind !== "immich") return;
    api
      .get("/immich/status")
      .then((s) => setImmichLinked(s.linked))
      .catch((err) => setImmichError(errorMessage(err, t("settings.publish.panel.immichStatusFailed"))));
  }, [existing, kind, immichTry, t]);

  // Saves run one at a time so the server ends on the last change made.
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  function save(body: Record<string, unknown>, undo: () => void) {
    if (!dest) return;
    setChecked(null);
    saving.current = saving.current.then(async () => {
      setError(null);
      try {
        onSaved(await api.patch(`/publish/destinations/${dest.id}`, body));
      } catch (err) {
        undo();
        setError(errorMessage(err, t("settings.publish.panel.saveFailed")));
      }
    });
  }

  function changeRule(next: PublishRule) {
    const before = rule;
    setRule(next);
    save({ rule: next }, () => setRule(before));
  }

  function toggleMode(mode: Mode, on: boolean) {
    const current = rule.modes ?? enabledModes;
    const next = on ? [...new Set([...current, mode])] : current.filter((m) => m !== mode);
    // Every mode that's on is the same as no filter, and keeps covering modes turned on later.
    changeRule({ ...rule, modes: enabledModes.every((m) => next.includes(m)) ? null : next });
  }

  async function chooseFolder() {
    setPicking(true);
    const native = await pickFolderNative(path || undefined);
    setPicking(false);
    if (native === undefined) setBrowsing(true);
    else if (native !== null) pick(native);
  }
  function pick(folder: string) {
    setBrowsing(false);
    setPath(folder);
    if (!name.trim())
      setName(
        folder
          .replace(/[\\/]+$/, "")
          .split(/[\\/]/)
          .pop() || folder,
      );
  }

  async function add() {
    setAdding(true);
    setError(null);
    try {
      onCreated(
        await api.post("/publish/destinations", {
          kind,
          name: name.trim() || kindOptions.find((o) => o.value === kind)!.label,
          config: kind === "folder" ? { path, layout } : kind === "immich" ? { albums: albumsInImmich } : {},
          rule,
          hideSensitive,
          retireReplaced: retire,
        }),
      );
    } catch (err) {
      setError(errorMessage(err, t("settings.publish.panel.addFailed")));
    } finally {
      setAdding(false);
    }
  }

  async function remove() {
    if (!dest) return;
    const free = { current: false };
    const kept = dest.keptBytes ?? 0;
    const ok = await confirm({
      title: t("settings.publish.panel.removeTitle", { name: dest.name }),
      message:
        kept > 0 ? (
          <div className="space-y-3">
            <p>{t("settings.publish.panel.removeMessage")}</p>
            <FreeCopiesOption size={formatBytes(kept)} onChange={(on) => (free.current = on)} />
          </div>
        ) : (
          t("settings.publish.panel.removeMessage")
        ),
      confirmLabel: t("settings.publish.panel.removeConfirm"),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/publish/destinations/${dest.id}${free.current ? "?freeCopies=1" : ""}`);
      onRemoved();
    } catch (err) {
      setError(errorMessage(err, t("settings.publish.panel.saveFailed")));
    }
  }

  const kindOptions: Array<{ value: DestinationKind; label: string; icon: ReactNode }> = [
    { value: "folder", label: t("settings.publish.kind.folder"), icon: <KindIcon kind="folder" /> },
    { value: "immich", label: t("settings.publish.kind.immich"), icon: <KindIcon kind="immich" /> },
    ...(applePhotos
      ? [
          {
            value: "applePhotos" as const,
            label: t("settings.publish.kind.applePhotos"),
            icon: <KindIcon kind="applePhotos" />,
          },
        ]
      : []),
  ];
  const canAdd = !adding && (kind !== "folder" || path !== "") && (kind !== "immich" || immichLinked === true);
  const modeNames: Record<Mode, string> = {
    wildlife: t("library.modes.wildlife"),
    vehicles: t("library.modes.vehicles"),
    general: t("library.modes.general"),
    sports: t("library.modes.sports"),
  };
  const retireLabel =
    kind === "folder" ? t("settings.publish.panel.retireFolder") : t("settings.publish.panel.retireImmich");
  const retireLine =
    kind === "folder" ? t("settings.publish.panel.retireFolderLine") : t("settings.publish.panel.retireImmichLine");

  return (
    <SidePanel
      open={open}
      onClose={onClose}
      title={existing ? dest.name : t("settings.publish.panel.addTitle")}
      footerStart={
        existing ? (
          <Button size="sm" variant="ghost" onClick={() => void remove()}>
            {t("settings.publish.panel.remove")}
          </Button>
        ) : undefined
      }
      footer={
        existing ? (
          <Button size="sm" onClick={onClose}>
            {t("settings.publish.panel.done")}
          </Button>
        ) : (
          <>
            <Button size="sm" variant="secondary" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button size="sm" onClick={() => void add()} loading={adding} disabled={!canAdd}>
              {t("settings.publish.panel.add")}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-6 text-callout">
        {!existing && (
          <SegmentedControl
            label={t("settings.publish.kindLabel")}
            value={kind}
            options={kindOptions}
            onChange={setKind}
          />
        )}

        <label className="block space-y-1">
          <span className="text-ink">{t("settings.publish.panel.name")}</span>
          <TextField
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => {
              const next = name.trim();
              if (existing && next && next !== dest.name) save({ name: next }, () => setName(dest.name));
              else if (existing) setName(dest.name);
            }}
            className="w-full"
          />
        </label>

        {kind === "folder" && (
          <Section title={t("settings.publish.panel.folder")}>
            {browsing ? (
              <FolderBrowser initialPath={path || undefined} onChoose={pick} onCancel={() => setBrowsing(false)} />
            ) : (
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  {path ? (
                    <FolderPath path={path} />
                  ) : (
                    <span className="text-muted">{t("settings.publish.panel.noFolder")}</span>
                  )}
                </div>
                {!existing && (
                  <Button variant="secondary" size="sm" onClick={() => void chooseFolder()} disabled={picking}>
                    {t("settings.publish.panel.chooseFolder")}
                  </Button>
                )}
              </div>
            )}
            <div className="flex items-center justify-between gap-3">
              <span className="text-ink">{t("settings.publish.panel.layout")}</span>
              <SegmentedControl
                value={layout}
                options={[
                  { value: "library", label: t("settings.publish.panel.layoutLibrary") },
                  { value: "flat", label: t("settings.publish.panel.layoutFlat") },
                ]}
                onChange={(next: Layout) => {
                  const before = layout;
                  setLayout(next);
                  save({ config: { layout: next } }, () => setLayout(before));
                }}
              />
            </div>
            <p className="text-footnote text-muted">{t("settings.publish.panel.folderLine")}</p>
          </Section>
        )}

        {kind === "immich" && (
          <Section title={t("settings.publish.kind.immich")}>
            {!existing && immichError ? (
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <FormMessage error={immichError} />
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  className="shrink-0"
                  onClick={() => {
                    setImmichError(null);
                    setImmichTry((n) => n + 1);
                  }}
                >
                  {t("settings.publish.panel.retry")}
                </Button>
              </div>
            ) : !existing && immichLinked === false ? (
              <>
                <p className="text-muted">{t("settings.publish.panel.immichLink")}</p>
                <ImmichLinkForm
                  onLinked={() => setImmichLinked(true)}
                  description={t("settings.publish.panel.immichWrites")}
                />
              </>
            ) : !existing && immichLinked === null ? null : (
              <ToggleRow
                label={t("settings.publish.panel.immichAlbums")}
                description={t("settings.publish.panel.immichAlbumsLine")}
                checked={albumsInImmich}
                onChange={(on) => {
                  setAlbumsInImmich(on);
                  save({ config: { albums: on } }, () => setAlbumsInImmich(!on));
                }}
              />
            )}
          </Section>
        )}

        <Section title={t("settings.publish.panel.send")}>
          {enabledModes.length > 1 && (
            <div className="space-y-1">
              <p className="text-ink">{t("settings.publish.panel.modes")}</p>
              {enabledModes.map((m) => {
                const on = (rule.modes ?? enabledModes).includes(m);
                return (
                  <Checkbox
                    key={m}
                    checked={on}
                    disabled={on && (rule.modes ?? enabledModes).length === 1}
                    onChange={(v) => toggleMode(m, v)}
                  >
                    {modeNames[m]}
                  </Checkbox>
                );
              })}
            </div>
          )}
          <AlbumFilter ids={rule.albumIds} onChange={(albumIds) => changeRule({ ...rule, albumIds })} />
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="publish-rating" className="text-ink">
              {t("settings.publish.panel.rating")}
            </label>
            <Select
              id="publish-rating"
              variant="form"
              value={rule.minRating ?? ""}
              onChange={(e) => changeRule({ ...rule, minRating: e.target.value ? Number(e.target.value) : null })}
            >
              <option value="">{t("settings.publish.panel.ratingAny")}</option>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {t("settings.publish.panel.ratingMin", { count: n })}
                </option>
              ))}
            </Select>
          </div>
          <ToggleRow
            label={t("settings.publish.panel.hideSensitive")}
            description={t("settings.publish.panel.hideSensitiveLine")}
            checked={hideSensitive}
            onChange={(on) => {
              setHideSensitive(on);
              save({ hideSensitive: on }, () => setHideSensitive(!on));
            }}
          />
          <p className="text-footnote text-muted">{t("settings.publish.panel.fromNow")}</p>
          {kind !== "applePhotos" && (
            <ToggleRow
              label={retireLabel}
              description={retireLine}
              checked={retire}
              onChange={(on) => {
                setRetire(on);
                save({ retireReplaced: on }, () => setRetire(!on));
              }}
            />
          )}
        </Section>

        {existing && (
          <>
            {dest.kind === "applePhotos" && (dest.keptBytes ?? 0) > 0 && (
              <div className="flex items-center justify-between gap-3">
                <span className="text-ink">{t("settings.publish.panel.keptCopies")}</span>
                <span className="text-muted tabular-nums">{formatBytes(dest.keptBytes!)}</span>
              </div>
            )}
            <ToggleRow
              label={t("settings.publish.panel.pause")}
              description={t("settings.publish.panel.pauseLine")}
              checked={paused}
              onChange={(on) => {
                setPaused(on);
                save({ paused: on }, () => setPaused(!on));
              }}
            />
            {!dest.confirmedAt && (
              <PreviewStep dest={dest} checked={checked} onChecked={setChecked} onPublished={onClose} />
            )}
          </>
        )}
        <FormMessage error={error} />
      </div>
    </SidePanel>
  );
}

// Off unless ticked: Photos may still use the kept copies.
function FreeCopiesOption({ size, onChange }: { size: string; onChange: (on: boolean) => void }) {
  const { t } = useTranslation();
  const [on, setOn] = useState(false);
  return (
    <Checkbox
      checked={on}
      onChange={(v) => {
        setOn(v);
        onChange(v);
      }}
      description={t("settings.publish.panel.freeCopiesLine")}
    >
      {t("settings.publish.panel.freeCopies", { size })}
    </Checkbox>
  );
}

function AlbumFilter({ ids, onChange }: { ids: string[]; onChange: (ids: string[]) => void }) {
  const { t } = useTranslation();
  const [albums, setAlbums] = useState<Album[] | null>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    api
      .get("/albums")
      .then((r) => setAlbums(r.albums))
      .catch(() => setAlbums([]));
  }, []);
  if (!albums || albums.length === 0) return null;

  const q = query.trim().toLowerCase();
  const matches = albums.filter((a) => !q || a.name.toLowerCase().includes(q));
  const shown = matches.slice(0, ALBUMS_SHOWN);
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <p className="text-ink">{t("settings.publish.panel.albums")}</p>
        <div className="flex items-center gap-2 text-subheadline text-muted">
          {ids.length === 0
            ? t("settings.publish.panel.albumsAll")
            : t("settings.publish.panel.albumsChosen", { count: ids.length })}
          {ids.length > 0 && (
            <Button variant="link" size="sm" onClick={() => onChange([])}>
              {t("settings.publish.panel.albumsClear")}
            </Button>
          )}
        </div>
      </div>
      {albums.length > 8 && (
        <SearchInput
          value={query}
          onChange={setQuery}
          aria-label={t("settings.publish.panel.albumsFilter")}
          placeholder={t("settings.publish.panel.albumsFilter")}
        />
      )}
      <div className="max-h-60 space-y-1 overflow-y-auto">
        {shown.map((a) => (
          <Checkbox
            key={a.id}
            checked={ids.includes(a.id)}
            onChange={(on) => onChange(on ? [...ids, a.id] : ids.filter((x) => x !== a.id))}
            labelClassName="break-words"
          >
            {a.name}
          </Checkbox>
        ))}
        {matches.length === 0 && (
          <p className="text-subheadline text-muted">{t("settings.publish.panel.albumsNone")}</p>
        )}
      </div>
      {matches.length > ALBUMS_SHOWN && (
        <p className="text-footnote text-muted">{t("settings.publish.panel.albumsMore", { count: ALBUMS_SHOWN })}</p>
      )}
    </div>
  );
}

const COUNT_LINES: Array<[PublishCountKey, (count: string, t: TFunction) => string]> = [
  ["alreadyThere", (count, t) => t("settings.publish.preview.alreadyThere", { count })],
  ["noEdit", (count, t) => t("settings.publish.preview.noEdit", { count })],
  ["sensitive", (count, t) => t("settings.publish.preview.sensitive", { count })],
  ["waiting", (count, t) => t("settings.publish.preview.waiting", { count })],
  ["failed", (count, t) => t("settings.publish.preview.failed", { count })],
];

// The first send: count what would go (nothing is sent), then Publish accepts it. The check runs
// in the background, so closing the panel doesn't stop it.
function PreviewStep({
  dest,
  checked,
  onChecked,
  onPublished,
}: {
  dest: Destination;
  checked: PublishStatus["counts"] | null;
  onChecked: (c: PublishStatus["counts"]) => void;
  onPublished: () => void;
}) {
  const { t } = useTranslation();
  const base = `/publish/destinations/${dest.id}`;
  const job = useJobPoll<PublishStatus>(`${base}/status`, {
    onFinish: (s) => s.dryRun && !s.error && !s.cancelled && onChecked(s.counts),
  });
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = !!job.status?.running;

  async function publish() {
    setPublishing(true);
    try {
      await api.post(`${base}/confirm`, {});
      onPublished();
    } catch (err) {
      setError(errorMessage(err, t("settings.publish.panel.saveFailed")));
      setPublishing(false);
    }
  }

  return (
    <Section title={t("settings.publish.publishNow")}>
      <p className="text-muted">
        {t(dest.lastRunAt ? "settings.publish.preview.widened" : "settings.publish.preview.intro")}
      </p>
      {running ? (
        <JobProgress
          status={job.status}
          phases={{
            checking: t("settings.publish.phase.checking"),
            counting: { label: t("settings.publish.phase.counting"), progress: "count" },
          }}
          onCancel={() => void job.cancel(`${base}/cancel`)}
          cancelling={job.cancelling}
        />
      ) : checked ? (
        <div className="space-y-1">
          <p className="text-ink">{t("settings.publish.preview.toSend", { count: checked.toSend })}</p>
          {COUNT_LINES.filter(([key]) => checked[key] > 0 && (key !== "sensitive" || dest.hideSensitive)).map(
            ([key, text]) => (
              <p key={key} className="text-subheadline text-muted">
                {text(formatNumber(checked[key]), t)}
              </p>
            ),
          )}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {!running && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void job.start(`${base}/preview`)}
            loading={job.starting}
          >
            {t("settings.publish.preview.check")}
          </Button>
        )}
        {checked && !running && (
          <Button size="sm" onClick={() => void publish()} loading={publishing}>
            {t("settings.publish.preview.publish")}
          </Button>
        )}
      </div>
      <FormMessage error={error ?? job.actionError ?? job.status?.error} />
    </Section>
  );
}
