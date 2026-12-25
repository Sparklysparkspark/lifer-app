import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { facetTag } from "@lifer/shared";
import { api, apiPath, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import EmptyState from "../../components/EmptyState";
import Lightbox, { type LightboxSlide } from "../../components/Lightbox";
import { LoadingScreen } from "../../components/LoadingScreen";
import Menu, { MenuItems, MenuPanel } from "../../components/Menu";
import PageHeader from "../../components/PageHeader";
import PhotoGrid from "../../components/PhotoGrid";
import RenameModal from "../../components/RenameModal";
import Select from "../../components/Select";
import { useDropdownMenu } from "../../hooks/useDropdownMenu";
import { usePhotoGridSize } from "../../hooks/usePhotoGridSize";
import { backStateFor } from "../../lib/backLabel";
import { formatNumber } from "../../lib/format";
import { librarySlide } from "../../lib/librarySlide";
import { useReadyMarker } from "../../lib/readyMarker";
import { useApiRoute } from "../../lib/resource";
import { usePhotoName } from "../../lib/speciesName";
import { useUndoable } from "./useSportsEvents";

type Item = ApiResponse<"/gallery">["items"][number];
type Detail = ApiResponse<"/sports/players/{id}">;

const PAGE = 200;
const NO_SELECT = { selectMode: false, selectedIds: new Set<string>(), toggle: () => {} };
const ALL = "all";
const NONE = "none";

/** A season's photos: the player's tag within that season's events. */
function galleryParams(detail: Detail, season: string, cursor: string | null) {
  const params = new URLSearchParams({ tag: facetTag("Player", detail.player.name), limit: String(PAGE) });
  if (cursor) params.set("cursor", cursor);
  if (season !== ALL)
    for (const e of detail.events)
      if ((e.seasonId ?? NONE) === season) params.append("tripId", e.tripId);
  return params;
}

/** The player's photos for `season`, a page at a time. */
function usePlayerPhotos(detail: Detail | null, season: string) {
  const [state, setState] = useState<{ items: Item[]; next: string | null; error: unknown }>({
    items: [],
    next: null,
    error: null,
  });
  const [loading, setLoading] = useState(true);
  const load = useCallback(
    async (cursor: string | null, signal?: AbortSignal) => {
      if (!detail) return;
      setLoading(true);
      // A season with no events has no photos to ask for; with no tripId the query means every photo.
      const empty = season !== ALL && !detail.events.some((e) => (e.seasonId ?? NONE) === season);
      try {
        const page = empty
          ? { items: [], nextCursor: null }
          : await api.get(apiPath("/gallery", {}, galleryParams(detail, season, cursor)), { signal });
        setState((prev) => ({
          items: cursor ? [...prev.items, ...page.items] : page.items,
          next: page.nextCursor ?? null,
          error: null,
        }));
      } catch (err) {
        if (!signal?.aborted) setState((prev) => ({ ...prev, error: err }));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [detail, season],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(null, controller.signal);
    return () => controller.abort();
  }, [load]);
  return { ...state, loading, more: () => load(state.next), reload: () => load(null) };
}

export default function PlayerPage() {
  const { id } = useParams<{ id: string }>();
  return <PlayerDetail key={id} id={id!} />;
}

function PlayerDetail({ id }: { id: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const menu = useDropdownMenu();
  const res = useApiRoute(apiPath("/sports/players/{id}", { id }));
  const seasons = useApiRoute(apiPath("/sports/seasons", {}));
  const detail = res.data;
  const [season, setSeason] = useState(ALL);
  const [renaming, setRenaming] = useState(false);
  const [lightbox, setLightbox] = useState<number | null>(null);
  const [thumbSizePx] = usePhotoGridSize();
  const speciesName = usePhotoName();
  const photos = usePlayerPhotos(detail, season);
  const run = useUndoable(res.reload);
  useReadyMarker(detail !== null);

  // The seasons the player has photos in, newest first as the seasons list orders them.
  const seasonChoices = useMemo(() => {
    if (!detail) return [];
    const used = new Set(detail.events.map((x) => x.seasonId ?? NONE));
    const named = (seasons.data?.items ?? []).filter((s) => used.has(s.id)).map((s) => ({ id: s.id, name: s.name }));
    return used.has(NONE) ? [...named, { id: NONE, name: t("sportsEvents.noSeason") }] : named;
  }, [detail, seasons.data, t]);

  const slides = useMemo<LightboxSlide[]>(
    () =>
      photos.items.map((p) =>
        librarySlide(p, speciesName(p), {
          rate: (captureId, rating) =>
            void api.patch(apiPath("/captures/{id}/rating", { id: captureId }), { rating }).then(photos.reload),
          reassign: () => {},
          changed: () => void photos.reload(),
          deleted: () => void photos.reload(),
        }),
      ),
    [photos, speciesName],
  );

  if (!detail)
    return res.error ? (
      <EmptyState
        title={t("sportsTeams.player.loadFailed")}
        error={res.error}
        action={{ label: t("common.retry"), onClick: () => void res.reload() }}
      />
    ) : (
      <LoadingScreen />
    );

  const { player } = detail;
  const remove = () => {
    let removed: ApiResponse<"/sports/players/{id}", "delete">["removed"] | null = null;
    void run(
      async () => {
        removed = (await api.delete(apiPath("/sports/players/{id}", { id: player.id }))).removed;
        navigate((location.state as { backTo?: string } | null)?.backTo ?? "/sports/teams");
      },
      async () => {
        if (!removed) return;
        const back = await api.post(apiPath("/sports/restore", {}), { kind: "player", removed });
        navigate(`/sports/players/${back.id}`);
      },
      t("sportsTeams.player.deleted", { name: player.name }),
      t("sportsTeams.player.deleteFailed"),
    );
  };

  return (
    <div data-mode="sports">
      <PageHeader
        title={<span className="line-clamp-2 break-words">{player.name}</span>}
        backFallbackTo="/sports/teams"
        backLabel={t("nav.teams")}
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => setRenaming(true)}>
              {t("sportsTeams.player.rename")}
            </Button>
            <Menu
              open={menu.openKey !== null}
              onToggle={() => menu.setOpenKey(menu.openKey ? null : true)}
              menuRef={menu.ref}
              trigger="toolbar"
              className="relative"
            >
              <MenuPanel className="w-48">
                <MenuItems
                  items={[
                    {
                      label: t("sportsTeams.player.showInGallery"),
                      onSelect: () =>
                        navigate(`/gallery?${new URLSearchParams({ tag: facetTag("Player", player.name) })}`),
                    },
                    {
                      label: t("common.delete"),
                      danger: true,
                      onSelect: () => {
                        menu.setOpenKey(null);
                        remove();
                      },
                    },
                  ]}
                />
              </MenuPanel>
            </Menu>
          </div>
        }
      >
        <p className="text-callout text-muted">
          {t("sportsEvents.photoCount", { count: detail.photoCount })}
        </p>
      </PageHeader>

      <main className="space-y-section p-page">
        {detail.places.length > 0 && (
          <section aria-labelledby="player-places" className="max-w-3xl space-y-2">
            <h2 id="player-places" className="text-headline font-semibold">
              {t("sportsTeams.player.places")}
            </h2>
            <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-panel border border-line bg-surface">
              {detail.places.map((p) => (
                <li
                  key={`${p.teamId}-${p.seasonId ?? NONE}`}
                  className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto] items-baseline gap-3 px-4 py-2 text-callout"
                >
                  <span className="break-words text-muted">{p.season ?? t("sportsEvents.noSeason")}</span>
                  <Link
                    to={`/sports/teams/${p.teamId}`}
                    state={backStateFor(location, t, player.name)}
                    className="break-words text-link hover:underline"
                  >
                    {p.team}
                  </Link>
                  <span className="tabular-nums">
                    {[p.number && `#${p.number}`, p.position].filter(Boolean).join(", ")}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-label={t("sportsTeams.player.photos")} className="space-y-3">
          {seasonChoices.length > 0 && (
            <Select label={t("sportsTeams.season.label")} value={season} onChange={(e) => setSeason(e.target.value)}>
              <option value={ALL}>{t("sportsTeams.player.allSeasons")}</option>
              {seasonChoices.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          )}
          {photos.error && photos.items.length === 0 ? (
            <EmptyState
              compact
              title={t("sportsTeams.player.photosFailed")}
              error={photos.error}
              action={{ label: t("common.retry"), onClick: () => void photos.reload() }}
            />
          ) : photos.loading && photos.items.length === 0 ? (
            <LoadingScreen />
          ) : photos.items.length === 0 ? (
            <EmptyState compact title={t("sportsTeams.player.noPhotos")} />
          ) : (
            <PhotoGrid
              items={photos.items}
              idFor={(p) => p.captureId}
              tileFor={(p) => ({ ...p, alt: speciesName(p) })}
              columnWidth={thumbSizePx}
              select={NO_SELECT}
              onOpen={setLightbox}
            />
          )}
          {photos.next && (
            <div className="flex justify-center py-2">
              <Button variant="secondary" loading={photos.loading} onClick={() => void photos.more()}>
                {t("sportsTeams.player.showMore", { count: formatNumber(PAGE) })}
              </Button>
            </div>
          )}
        </section>
      </main>

      {lightbox !== null && (
        <Lightbox
          slides={slides}
          index={lightbox}
          onIndexChange={setLightbox}
          onClose={() => setLightbox(null)}
          backLabel={player.name}
        />
      )}
      {renaming && (
        <RenameModal
          title={t("sportsTeams.player.rename")}
          initialName={player.name}
          onCancel={() => setRenaming(false)}
          onSave={async (name) => {
            await api.patch(apiPath("/sports/players/{id}", { id: player.id }), { name });
            setRenaming(false);
            await run(
              async () => {},
              async () => void (await api.patch(apiPath("/sports/players/{id}", { id: player.id }), { name: player.name })),
              t("sportsTeams.player.renamed", { name }),
              t("sportsTeams.player.renameFailed"),
            );
          }}
        />
      )}
    </div>
  );
}
