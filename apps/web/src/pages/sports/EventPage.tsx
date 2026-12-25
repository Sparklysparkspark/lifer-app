import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { parseFacetTag } from "@lifer/shared";
import Button from "../../components/Button";
import EmptyState from "../../components/EmptyState";
import { LoadingScreen } from "../../components/LoadingScreen";
import Lightbox, { type LightboxSlide } from "../../components/Lightbox";
import Menu, { MenuItem, MenuPanel } from "../../components/Menu";
import Modal from "../../components/Modal";
import PageHeader from "../../components/PageHeader";
import PhotoGrid from "../../components/PhotoGrid";
import Pill from "../../components/Pill";
import Select from "../../components/Select";
import { SelectionBar } from "../../components/SelectionActionRow";
import SelectModeToggle from "../../components/SelectModeToggle";
import SidePanel from "../../components/SidePanel";
import TagEditor from "../../components/TagEditor";
import TextField, { NameField } from "../../components/TextField";
import FormMessage from "../../components/FormMessage";
import { useDropdownMenu } from "../../hooks/useDropdownMenu";
import { usePhotoGridSize } from "../../hooks/usePhotoGridSize";
import { useSelectMode } from "../../hooks/useSelectMode";
import { useToast } from "../../hooks/useToast";
import { api, apiPath, type ApiResponse } from "../../api/client";
import { errorMessage } from "../../lib/errorMessage";
import { useApiRoute } from "../../lib/resource";
import { formatDate, formatNumber } from "../../lib/format";
import { librarySlide } from "../../lib/librarySlide";
import { useReadyMarker } from "../../lib/readyMarker";
import { usePhotoName } from "../../lib/speciesName";
import RosterTagDialog from "./RosterTagDialog";
import {
  eventMatchup,
  eventsNear,
  useEvent,
  useEventActions,
  type EventDetails,
  type Season,
  type SportsEvent,
} from "./useSportsEvents";

type Photo = ApiResponse<"/trips/{id}/photos">["items"][number];
const photoId = (p: Photo) => p.captureId;

/** Team and player tags on the photos, with how many photos carry each. */
function tagCounts(photos: Photo[]) {
  const counts = new Map<string, { facet: "Team" | "Player"; value: string; count: number }>();
  for (const p of photos) {
    for (const tag of p.tags) {
      const parsed = parseFacetTag(tag);
      if (parsed?.facet !== "Team" && parsed?.facet !== "Player") continue;
      const e = counts.get(tag) ?? { facet: parsed.facet, value: parsed.value, count: 0 };
      e.count += 1;
      counts.set(tag, e);
    }
  }
  return [...counts.entries()]
    .map(([tag, v]) => ({ tag, ...v }))
    .sort((a, b) => (a.facet === b.facet ? b.count - a.count : a.facet === "Team" ? -1 : 1));
}

function EditPanel({
  event,
  seasons,
  onClose,
  onSave,
}: {
  event: SportsEvent;
  seasons: Season[];
  onClose: () => void;
  onSave: (d: EventDetails) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(event.name);
  const [date, setDate] = useState(event.date ?? "");
  const [venue, setVenue] = useState(event.venue ?? "");
  const [score, setScore] = useState(event.score ?? "");
  const [seasonId, setSeasonId] = useState(event.seasonId ?? "");
  const [teamNames, setTeamNames] = useState(event.teams.map((x) => x.name));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allTeams = useApiRoute(apiPath("/sports/teams", {})).data?.teams;
  const valid = name.trim() !== "" && date !== "";

  // Names typed that aren't a team yet become teams of this event's sport.
  async function teamIds() {
    const known = new Map((allTeams ?? []).map((x) => [x.name.toLowerCase(), x.id]));
    const sides = new Map(event.teams.map((x) => [x.teamId, x.side]));
    const out: EventDetails["teams"] = [];
    for (const n of teamNames) {
      const id =
        known.get(n.toLowerCase()) ??
        (await api.post(apiPath("/sports/teams", {}), { sport: event.sport as "soccer", name: n })).id;
      out.push({ teamId: id, side: sides.get(id) ?? null });
    }
    return out;
  }
  return (
    <SidePanel
      open
      onClose={onClose}
      title={t("sportsEvents.edit.title")}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" form="event-details" disabled={!valid} loading={saving}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <form
        id="event-details"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          setSaving(true);
          setError(null);
          teamIds()
            .then((teams) => {
              onSave({
                name: name.trim(),
                date,
                venue: venue.trim() || null,
                score: score.trim() || null,
                seasonId: seasonId || null,
                teams,
              });
              onClose();
            })
            .catch((err: unknown) => {
              setError(errorMessage(err, t("sportsEvents.saveFailed")));
              setSaving(false);
            });
        }}
      >
        <label className="block space-y-1">
          <span className="text-footnote font-medium">{t("sportsEvents.edit.name")}</span>
          <NameField value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="block space-y-1">
          <span className="text-footnote font-medium">{t("sportsEvents.edit.date")}</span>
          <TextField type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="block space-y-1">
          <span className="text-footnote font-medium">{t("sportsEvents.edit.venue")}</span>
          <TextField value={venue} maxLength={500} onChange={(e) => setVenue(e.target.value)} />
        </label>
        <label className="block space-y-1">
          <span className="text-footnote font-medium">{t("sportsEvents.edit.score")}</span>
          <TextField value={score} maxLength={500} onChange={(e) => setScore(e.target.value)} />
        </label>
        <label className="block space-y-1">
          <span className="text-footnote font-medium">{t("sportsEvents.edit.season")}</span>
          <Select className="w-full" value={seasonId} onChange={(e) => setSeasonId(e.target.value)}>
            <option value="">{t("sportsEvents.noSeason")}</option>
            {seasons
              .filter((s) => s.sport === event.sport)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </Select>
        </label>
        <div className="space-y-1">
          <span className="text-footnote font-medium">{t("sportsTeams.eventTeams")}</span>
          <TagEditor
            compact
            tags={teamNames}
            existingTags={(allTeams ?? []).filter((x) => x.sport === event.sport).map((x) => x.name)}
            onChange={setTeamNames}
            placeholder={t("sportsTeams.addTeam")}
          />
        </div>
        <FormMessage error={error} />
      </form>
    </SidePanel>
  );
}

function MergeDialog({
  event,
  onClose,
  onPick,
}: {
  event: SportsEvent;
  onClose: () => void;
  onPick: (other: SportsEvent) => void;
}) {
  const { t } = useTranslation();
  const [near, setNear] = useState<SportsEvent[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    eventsNear(event)
      .then((list) => live && setNear(list))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [event]);
  return (
    <Modal
      open
      onClose={onClose}
      title={t("sportsEvents.merge.title")}
      description={t("sportsEvents.merge.description", { name: event.name })}
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t("common.cancel")}
        </Button>
      }
    >
      {failed ? (
        <EmptyState compact title={t("sportsEvents.merge.failed")} />
      ) : near === null ? (
        <LoadingScreen />
      ) : near.length === 0 ? (
        <EmptyState compact title={t("sportsEvents.merge.none")} />
      ) : (
        <ul className="max-h-80 space-y-1 overflow-y-auto">
          {near.map((e) => (
            <li key={e.tripId}>
              {/* raw-control: a row of the merge list. */}
              <button
                type="button"
                onClick={() => {
                  onPick(e);
                  onClose();
                }}
                className="w-full rounded-control px-3 py-2 text-left hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-accent"
              >
                <span className="line-clamp-2 break-words text-callout" title={e.name}>
                  {e.name}
                </span>
                <span className="block truncate text-footnote text-muted">
                  {formatDate(e.date, "medium")} · {t("sportsEvents.photoCount", { count: e.photoCount })}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

export default function EventPage() {
  const { id } = useParams<{ id: string }>();
  // Keyed by event, so moving to another starts with no selection, filter or open panel.
  return <EventDetail key={id} />;
}

function EventDetail() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { event, photos, seasons, error, reload } = useEvent(id);
  const actions = useEventActions(reload);
  const toast = useToast();
  const menu = useDropdownMenu();
  const [editing, setEditing] = useState(false);
  const [merging, setMerging] = useState(false);
  const [tagging, setTagging] = useState(false);
  const [tag, setTag] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<number | null>(null);
  const [thumbSizePx] = usePhotoGridSize();
  const speciesName = usePhotoName();
  useReadyMarker(event !== null && photos !== null);

  const shown = useMemo(
    () => (tag ? (photos ?? []).filter((p) => p.tags.includes(tag)) : (photos ?? [])),
    [photos, tag],
  );
  const strip = useMemo(() => tagCounts(photos ?? []), [photos]);
  const select = useSelectMode(shown, photoId, false, { pruneToItems: true });
  const slides = useMemo<LightboxSlide[]>(
    () =>
      shown.map((p) => ({
        ...librarySlide(p, speciesName(p), {
          rate: (captureId, rating) =>
            void api.patch(apiPath("/captures/{id}/rating", { id: captureId }), { rating }).then(reload),
          reassign: () => {},
          changed: () => void reload(),
          deleted: () => void reload(),
        }),
        // The same tag field as the Gallery's viewer, roster names and #23 included.
        tags: p.tags,
        onTagsChange: (tags: string[]) =>
          void api
            .patch(apiPath("/captures/{id}/tags", { id: p.captureId }), { tags })
            .catch((err: unknown) => toast.error(errorMessage(err, t("gallery.edits.tagsFailed"))))
            .then(reload),
      })),
    [shown, speciesName, reload, toast, t],
  );
  const tagOptions = useMemo(() => [...new Set((photos ?? []).flatMap((p) => p.tags))].sort(), [photos]);

  if (!event || !photos) {
    return error ? (
      <EmptyState
        title={t("sportsEvents.loadFailed")}
        error={error}
        action={{ label: t("common.retry"), onClick: () => void reload() }}
      />
    ) : (
      <LoadingScreen />
    );
  }

  const facts = [formatDate(event.date, "medium"), event.venue, eventMatchup(event)].filter(Boolean).join(" · ");

  return (
    <div data-mode="sports">
      <PageHeader
        title={<span className="line-clamp-2 break-words">{event.name}</span>}
        backFallbackTo="/sports"
        backLabel={t("nav.events")}
        actions={
          <div className="flex items-center gap-2">
            <SelectModeToggle
              active={select.selectMode}
              onEnter={() => select.setSelectMode(true)}
              onExit={select.exit}
            />
            <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
              {t("sportsEvents.edit.button")}
            </Button>
            <Menu
              open={menu.openKey !== null}
              onToggle={() => menu.setOpenKey(menu.openKey ? null : true)}
              menuRef={menu.ref}
              trigger="toolbar"
              className="relative"
            >
              <MenuPanel className="w-44">
                <MenuItem
                  onSelect={() => {
                    menu.setOpenKey(null);
                    setMerging(true);
                  }}
                >
                  {t("sportsEvents.merge.menu")}
                </MenuItem>
                <MenuItem
                  danger
                  onSelect={() => {
                    menu.setOpenKey(null);
                    void actions.remove(event).then((ok) => ok && navigate("/sports"));
                  }}
                >
                  {t("common.delete")}
                </MenuItem>
              </MenuPanel>
            </Menu>
          </div>
        }
      >
        {facts && <p className="break-words text-callout text-muted">{facts}</p>}
      </PageHeader>

      {select.selectMode && (
        <SelectionBar
          count={select.selectedIds.size}
          total={shown.length}
          onSelectAll={() => select.setSelectedIds(new Set(shown.map(photoId)))}
          onDeselectAll={select.clear}
          emptyText={t("gallery.select.none")}
          actions={[
            {
              key: "tag",
              label: t("gallery.select.addTag"),
              onClick: () => setTagging(true),
              variant: "primary",
            },
            {
              key: "split",
              label: t("sportsEvents.splitAction"),
              onClick: () => {
                const ids = [...select.selectedIds];
                void actions.split(event, ids).then((ok) => {
                  if (ok) select.exit();
                });
              },
            },
          ]}
        />
      )}

      <main className="space-y-4 p-page">
        {strip.length > 0 && (
          <div role="group" aria-label={t("sportsEvents.filterBy")} className="flex flex-wrap gap-2">
            {strip.map((s) => (
              <Pill key={s.tag} size="sm" active={tag === s.tag} onClick={() => setTag(tag === s.tag ? null : s.tag)}>
                {s.value} {formatNumber(s.count)}
              </Pill>
            ))}
          </div>
        )}
        {shown.length === 0 ? (
          <EmptyState
            compact
            title={tag ? t("sportsEvents.noneWithTag") : t("sportsEvents.noPhotos")}
            action={tag ? { label: t("gallery.empty.showAll"), onClick: () => setTag(null) } : undefined}
          />
        ) : (
          <PhotoGrid
            items={shown}
            idFor={photoId}
            tileFor={(p) => ({ ...p, alt: speciesName(p) })}
            columnWidth={thumbSizePx}
            select={select}
            onOpen={setLightbox}
          />
        )}
      </main>

      {lightbox !== null && (
        <Lightbox
          slides={slides}
          index={lightbox}
          onIndexChange={setLightbox}
          onClose={() => setLightbox(null)}
          backLabel={event.name}
          tagOptions={tagOptions}
          roster={{ firstTeamIds: event.teams.map((x) => x.teamId), seasonId: event.seasonId }}
        />
      )}
      {editing && (
        <EditPanel
          event={event}
          seasons={seasons}
          onClose={() => setEditing(false)}
          onSave={(d) => void actions.save(event, d)}
        />
      )}
      {tagging && (
        <RosterTagDialog
          photos={shown.filter((p) => select.selectedIds.has(p.captureId))}
          firstTeamIds={event.teams.map((x) => x.teamId)}
          seasonId={event.seasonId}
          onChanged={() => void reload()}
          onClose={(tagged) => {
            setTagging(false);
            if (tagged) select.exit();
          }}
        />
      )}
      {merging && (
        <MergeDialog
          event={event}
          onClose={() => setMerging(false)}
          onPick={(other) => void actions.merge(event, other)}
        />
      )}
    </div>
  );
}
