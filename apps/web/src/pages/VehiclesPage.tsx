import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { api, ApiError, apiPath } from "../api/client";
import Button from "../components/Button";
import EmptyState from "../components/EmptyState";
import LibraryPhotoViewer from "../components/LibraryPhotoViewer";
import type { LightboxSlide } from "../components/Lightbox";
import { LoadingScreen } from "../components/LoadingScreen";
import PageHeader from "../components/PageHeader";
import PhotoGrid from "../components/PhotoGrid";
import { PhotoViewMenu } from "../components/PhotoGridControls";
import SearchInput from "../components/SearchInput";
import Select from "../components/Select";
import { SelectionBar } from "../components/SelectionActionRow";
import SelectModeToggle from "../components/SelectModeToggle";
import { deleteBarActions, useDeleteCaptures } from "../hooks/useDeleteCaptures";
import { useModes } from "../hooks/useModes";
import { useMoveMode } from "../hooks/useMoveMode";
import { usePersistedState } from "../hooks/usePersistedState";
import { usePhotoGridSize } from "../hooks/usePhotoGridSize";
import { useScrollMemory } from "../hooks/useScrollMemory";
import { useSelectMode } from "../hooks/useSelectMode";
import { useSettings } from "../hooks/useSettings";
import { useToast } from "../hooks/useToast";
import { errorMessage } from "../lib/errorMessage";
import { formatNumber } from "../lib/format";
import { modeName } from "../lib/modeName";
import { photoSlide } from "../lib/photoSlide";
import { useReadyMarker } from "../lib/readyMarker";
import { useApiRoute } from "../lib/resource";
import {
  NONE,
  PRESET_AXES,
  axisLabel,
  axisOptions,
  groupLabel,
  isAxis,
  type Axis,
  type VehiclePhoto,
} from "./vehicles/axes";
import IdentifyVehicleDialog from "./vehicles/IdentifyVehicleDialog";

// Photos asked for at a time; More loads the next lot.
const PAGE = 500;
// A group list longer than this gets its own filter.
const FILTER_GROUPS_FROM = 8;

/** Vehicle photos grouped by any axis (kind, make, model, event, car number...), two levels deep,
 *  with search by name or by what the picture shows. */
export default function VehiclesPage() {
  const { settings, error: settingsError } = useSettings();
  const on = useModes().includes("vehicles");
  if (!settings && !settingsError) return <LoadingScreen showBackLink={false} />;
  // Off, the page isn't there: opening it switches nothing on.
  return on ? <Vehicles /> : <Navigate to="/" replace />;
}

function Vehicles() {
  const { t } = useTranslation();
  const toast = useToast();
  const navigate = useNavigate();
  const { settings } = useSettings();
  const modes = useModes();
  const [params, setParams] = useSearchParams();
  // The address wins (Back), then the last choice (relaunch), then the preset.
  const [saved, setSaved] = usePersistedState<[string, string] | null>("vehicles:grouping", null);
  const preset = PRESET_AXES[settings?.vehiclePreset ?? "spotter"];
  const pick = (key: "by" | "then", i: 0 | 1): Axis => {
    const v = params.get(key) ?? saved?.[i];
    return isAxis(v) ? v : preset[i];
  };
  const by = pick("by", 0);
  const then = pick("then", 1);
  const group = params.get("g");
  const q = params.get("q") ?? "";
  const [query, setQuery] = useState(q);
  const [groupFilter, setGroupFilter] = useState("");
  const [thumbSizePx, setThumbSizePx] = usePhotoGridSize();
  const [viewing, setViewing] = useState<number | null>(null);
  const [identifying, setIdentifying] = useState<string[] | null>(null);
  const [finding, setFinding] = useState(false);

  const setParam = useCallback(
    (changes: Record<string, string | null>) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(changes)) {
            if (v === null || v === "") next.delete(k);
            else next.set(k, v);
          }
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  const regroup = (nextBy: Axis, nextThen: Axis) => {
    setSaved([nextBy, nextThen]);
    setParam({ by: nextBy, then: nextThen, ...(nextBy !== by && { g: null }) });
  };

  // Typing searches after a pause, not on every key.
  useEffect(() => {
    if (query === q) return;
    const timer = setTimeout(() => setParam({ q: query.trim(), g: null }), 250);
    return () => clearTimeout(timer);
  }, [query, q, setParam]);

  const groups = useApiRoute(apiPath("/vehicles/groups", {}, { by, ...(q && { q }) }));
  // The first page through the shared cache; More appends the next pages for the same path.
  const query0 = { ...(q && { q }), then, limit: PAGE, ...(group !== null && { by, value: group }) };
  const firstPath = apiPath("/vehicles/photos", {}, query0);
  const first = useApiRoute(firstPath);
  const [extra, setExtra] = useState<{ path: string; items: VehiclePhoto[] } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const items = [...(first.data?.items ?? []), ...(extra && extra.path === firstPath ? extra.items : [])];
  const total = first.data?.total ?? 0;
  const reload = () => {
    setExtra(null);
    void first.reload();
    void groups.reload();
  };
  const ready = !!groups.data && !!first.data;
  useReadyMarker(ready);
  useScrollMemory(ready);

  async function more() {
    setLoadingMore(true);
    try {
      const next = await api.get(apiPath("/vehicles/photos", {}, { ...query0, offset: items.length }));
      setExtra((now) => ({
        path: firstPath,
        items: [...(now?.path === firstPath ? now.items : []), ...next.items],
      }));
    } catch (err) {
      toast.error(errorMessage(err, t("vehicles.loadFailed")));
    } finally {
      setLoadingMore(false);
    }
  }

  const select = useSelectMode(items, (p) => p.captureId, false, { pruneToItems: true });
  const selected = [...select.selectedIds];
  const { deleteSelected } = useDeleteCaptures({
    select,
    onDeleted: (ids) => {
      const gone = new Set(ids);
      first.setData(
        (now) => now && { total: now.total - ids.length, items: now.items.filter((p) => !gone.has(p.captureId)) },
      );
      setExtra((now) => now && { ...now, items: now.items.filter((p) => !gone.has(p.captureId)) });
      void groups.reload();
    },
    reload,
  });
  const { move, speciesDialog } = useMoveMode(reload);

  const gridGroups = (() => {
    const out: Array<{ key: string; label: string; entries: Array<{ item: VehiclePhoto; i: number }> }> = [];
    items.forEach((item, i) => {
      const value = item.groupValue ?? NONE;
      const last = out.at(-1);
      if (last?.key === value) last.entries.push({ item, i });
      else out.push({ key: value, label: groupLabel(then, value, item.groupLabel ?? ""), entries: [{ item, i }] });
    });
    return out;
  })();

  const photoIds = items.map((p) => p.photoId ?? "");
  const slides = items.map((p): LightboxSlide =>
    // A photo whose file isn't in the library yet still opens, to name it.
    p.photoId
      ? photoSlide({ ...p, photoId: p.photoId, domain: "vehicles" })
      : { url: "", noPreview: true, captureId: p.captureId, domain: "vehicles" },
  );

  async function findInLibrary() {
    setFinding(true);
    try {
      // Already running is fine: Review shows its progress either way.
      await api.post("/vehicles/find").catch((err: unknown) => {
        if (!(err instanceof ApiError && err.status === 409)) throw err;
      });
      navigate("/review");
    } catch (err) {
      toast.error(errorMessage(err, t("vehicles.findFailed")));
    } finally {
      setFinding(false);
    }
  }

  const header = (actions?: React.ReactNode) => <PageHeader topLevel title={t("nav.vehicles")} actions={actions} />;

  if (!groups.data) {
    return (
      <div className="flex-1 bg-canvas">
        {header()}
        {groups.error ? (
          <EmptyState
            title={t("vehicles.loadFailed")}
            error={groups.error}
            action={{ label: t("common.retry"), onClick: () => void groups.reload() }}
          />
        ) : (
          <LoadingScreen showBackLink={false} label={t("vehicles.loading")} />
        )}
      </div>
    );
  }

  const options = axisOptions(groups.data.facets, [by, then]);
  const filter = groupFilter.trim().toLowerCase();
  const shownGroups = filter
    ? groups.data.groups.filter((g) => groupLabel(by, g.value, g.label).toLowerCase().includes(filter))
    : groups.data.groups;
  const hrefFor = (value: string | null) => {
    const next = new URLSearchParams(params);
    next.set("by", by);
    next.set("then", then);
    if (value === null) next.delete("g");
    else next.set("g", value);
    return `?${next.toString()}`;
  };
  const libraryEmpty = groups.data.total === 0 && !q;
  // Every photo lands in the one "No <axis>" group: say so rather than show a list of one.
  const noAxisData = groups.data.groups.length === 1 && groups.data.groups[0].value === NONE;
  const axisSelect = (label: string, value: Axis, onChange: (axis: Axis) => void) => (
    <Select label={label} value={value} onChange={(e) => onChange(e.target.value as Axis)}>
      {options.map((a) => (
        <option key={a} value={a}>
          {axisLabel(a)}
        </option>
      ))}
    </Select>
  );
  const moveTargets = modes.filter((m) => m !== "vehicles");

  return (
    <div className="flex flex-1 flex-col bg-canvas">
      {header(
        !libraryEmpty && (
          <>
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder={t("vehicles.search")}
              aria-label={t("vehicles.search")}
              className="w-72 max-w-full"
            />
            {axisSelect(t("vehicles.groupBy"), by, (axis) => regroup(axis, then))}
            {axisSelect(t("vehicles.thenBy"), then, (axis) => regroup(by, axis))}
            <PhotoViewMenu
              sections={["size"]}
              activeCount={0}
              size={{ value: thumbSizePx, onChange: setThumbSizePx }}
            />
            <SelectModeToggle
              active={select.selectMode}
              onEnter={() => select.setSelectMode(true)}
              onExit={select.exit}
            />
          </>
        ),
      )}
      {libraryEmpty ? (
        <EmptyState
          title={t("vehicles.empty.title")}
          description={t("vehicles.empty.description")}
          action={{ label: t("vehicles.empty.find"), onClick: () => void findInLibrary(), loading: finding }}
          secondaryAction={{ label: t("nav.importPhotos"), onClick: () => navigate("/import") }}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          {/* Beside the photos as they scroll on a wide window, above them on a narrow one. */}
          <nav
            aria-label={t("vehicles.groupsLabel", { axis: axisLabel(by) })}
            className="flex max-h-72 shrink-0 flex-col gap-0.5 self-stretch overflow-y-auto border-b border-line p-2 lg:sticky lg:top-0 lg:max-h-dvh lg:w-72 lg:self-start lg:border-r lg:border-b-0"
          >
            {groups.data.groups.length > FILTER_GROUPS_FROM && (
              <SearchInput
                value={groupFilter}
                onChange={setGroupFilter}
                placeholder={t("vehicles.filterGroups", { axis: axisLabel(by) })}
                aria-label={t("vehicles.filterGroups", { axis: axisLabel(by) })}
                className="mb-1"
              />
            )}
            <GroupLink label={t("vehicles.all")} count={groups.data.total} active={group === null} to={hrefFor(null)} />
            {noAxisData ? (
              <p className="px-3 py-2 text-footnote text-muted">{t("vehicles.noAxisData", { axis: axisLabel(by) })}</p>
            ) : (
              shownGroups.map((g) => (
                <GroupLink
                  key={g.value}
                  label={groupLabel(by, g.value, g.label)}
                  count={g.count}
                  active={group === g.value}
                  to={hrefFor(g.value)}
                />
              ))
            )}
            {filter && shownGroups.length === 0 && (
              <p className="px-3 py-2 text-footnote text-muted">{t("vehicles.noGroups")}</p>
            )}
          </nav>
          <main className="min-w-0 flex-1">
            {select.selectMode && (
              <SelectionBar
                count={select.selectedIds.size}
                total={items.length}
                onSelectAll={() => select.setSelectedIds(new Set(items.map((p) => p.captureId)))}
                onDeselectAll={select.clear}
                emptyText={t("vehicles.select.none")}
                actions={[
                  {
                    key: "identify",
                    label: t("vehicles.select.identify"),
                    onClick: () => setIdentifying(selected),
                    variant: "primary",
                  },
                  ...moveTargets.map((m) => ({
                    key: `moveTo-${m}`,
                    label: t("photoMenu.moveTo", { mode: modeName(t, m) }),
                    onClick: () => void move(selected, m).then((moved) => moved && select.exit()),
                    menuOnly: true,
                  })),
                  ...deleteBarActions(t, false, deleteSelected),
                ]}
              />
            )}
            <div className="p-page">
              {first.error != null && !first.data ? (
                <EmptyState
                  compact
                  title={t("vehicles.loadFailed")}
                  error={first.error}
                  action={{ label: t("common.retry"), onClick: () => void first.reload() }}
                />
              ) : !first.data ? (
                <LoadingScreen showBackLink={false} label={t("vehicles.loading")} />
              ) : items.length === 0 ? (
                <EmptyState
                  compact
                  title={q ? t("vehicles.noMatch", { q }) : t("vehicles.noPhotos")}
                  {...(q && { action: { label: t("vehicles.clearSearch"), onClick: () => setQuery("") } })}
                />
              ) : (
                <>
                  <PhotoGrid
                    items={items}
                    idFor={(p) => p.captureId}
                    tileFor={(p) => ({
                      photoId: p.photoId,
                      alt: p.subjects[0]?.name ?? t("vehicles.unnamed"),
                      kind: p.kind,
                      durationSeconds: p.durationSeconds,
                      width: p.width,
                      height: p.height,
                    })}
                    columnWidth={thumbSizePx}
                    groups={gridGroups}
                    select={select}
                    onOpen={setViewing}
                  />
                  {total > items.length && (
                    <div className="mt-4 flex flex-col items-center gap-2">
                      <p className="text-footnote text-muted">
                        {t("vehicles.shown", {
                          count: total,
                          shown: formatNumber(items.length),
                          total: formatNumber(total),
                        })}
                      </p>
                      <Button variant="secondary" onClick={() => void more()} loading={loadingMore}>
                        {t("vehicles.more", {
                          count: Math.min(PAGE, total - items.length),
                          shown: formatNumber(Math.min(PAGE, total - items.length)),
                        })}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          </main>
        </div>
      )}

      {viewing !== null && items[viewing] && (
        <LibraryPhotoViewer
          photoIds={photoIds}
          slides={slides}
          index={viewing}
          onIndexChange={setViewing}
          onClose={() => setViewing(null)}
          onChanged={reload}
        />
      )}
      {identifying && (
        <IdentifyVehicleDialog captureIds={identifying} onClose={() => setIdentifying(null)} onChanged={reload} />
      )}
      {speciesDialog}
    </div>
  );
}

// One row of the group list, with its photo count; a link, so each group has its own address.
function GroupLink({ label, count, active, to }: { label: string; count: number; active: boolean; to: string }) {
  return (
    <Link
      to={to}
      replace
      aria-current={active ? "page" : undefined}
      title={label}
      // Offscreen rows skip layout, so thousands of groups scroll as easily as ten.
      style={{ contentVisibility: "auto", containIntrinsicSize: "auto 2.25rem" }}
      className={`flex shrink-0 items-center gap-2 rounded-control px-3 py-2 text-callout transition-colors ${
        active ? "bg-accent text-accent-fg hover:bg-accent/90" : "text-ink hover:bg-surface-muted"
      }`}
    >
      {/* The chosen group shows its whole name; the rest fold to two lines. */}
      <span className={`min-w-0 flex-1 break-words ${active ? "" : "line-clamp-2"}`}>{label}</span>
      <span className={`shrink-0 text-footnote tabular-nums ${active ? "" : "text-muted"}`}>{formatNumber(count)}</span>
    </Link>
  );
}
