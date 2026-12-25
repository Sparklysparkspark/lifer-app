import { useMemo, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { SPORTS } from "@lifer/shared";
import { ApiError, api, apiPath, type ApiBody, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import EmptyState from "../../components/EmptyState";
import FormMessage from "../../components/FormMessage";
import { LoadingScreen } from "../../components/LoadingScreen";
import { ManageList, ManageNoMatch, type ManageRow } from "../../components/ManageListPage";
import Menu, { MenuItems, MenuPanel } from "../../components/Menu";
import Modal from "../../components/Modal";
import PageHeader from "../../components/PageHeader";
import RenameModal from "../../components/RenameModal";
import SearchInput from "../../components/SearchInput";
import Select from "../../components/Select";
import TextField, { NameField } from "../../components/TextField";
import { useDropdownMenu } from "../../hooks/useDropdownMenu";
import { useToast } from "../../hooks/useToast";
import { backStateFor } from "../../lib/backLabel";
import { downloadFile } from "../../lib/downloadFile";
import { errorMessage } from "../../lib/errorMessage";
import { useReadyMarker } from "../../lib/readyMarker";
import { useApiRoute } from "../../lib/resource";
import RosterImportDialog from "./RosterImportDialog";
import { useUndoable } from "./useSportsEvents";

type Team = ApiResponse<"/sports/teams">["teams"][number];
type RosterLine = ApiResponse<"/sports/teams/{id}/roster">["roster"][number];
type Season = ApiResponse<"/sports/seasons">["items"][number];
type SportId = ApiBody<"/sports/teams", "post">["sport"];

const sportName = (id: string) => SPORTS.find((s) => s.id === id)?.name ?? id;
const matchesQuery = (text: string, query: string) => {
  const words = text.toLowerCase().split(/\s+/);
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((q) => words.some((w) => w.startsWith(q) || w.replace(/^#/, "").startsWith(q.replace(/^#/, ""))));
};

/** Teams by sport at /sports/teams; one team's roster at /sports/teams/:id. */
export default function TeamsPage() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const teams = useApiRoute(apiPath("/sports/teams", {}));
  useReadyMarker(teams.data !== null);
  if (!teams.data)
    return teams.error ? (
      <EmptyState
        title={t("sportsTeams.loadFailed")}
        error={teams.error}
        action={{ label: t("common.retry"), onClick: () => void teams.reload() }}
      />
    ) : (
      <LoadingScreen />
    );
  return id ? (
    <TeamDetail key={id} team={teams.data.teams.find((x) => x.id === id) ?? null} reload={teams.reload} />
  ) : (
    <TeamList teams={teams.data.teams} reload={teams.reload} />
  );
}

function TeamDialog({
  team,
  onClose,
  onSave,
}: {
  team: Team | null;
  onClose: () => void;
  onSave: (body: { sport: SportId; name: string; shortName: string | null }) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [sport, setSport] = useState<string>(team?.sport ?? "");
  const [name, setName] = useState(team?.name ?? "");
  const [shortName, setShortName] = useState(team?.shortName ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = name.trim() !== "" && sport !== "";
  return (
    <Modal
      open
      onClose={onClose}
      title={team ? t("sportsTeams.editTeam") : t("sportsTeams.newTeam")}
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        setSaving(true);
        setError(null);
        onSave({ sport: sport as SportId, name: name.trim(), shortName: shortName.trim() || null })
          .then(onClose)
          .catch((err: unknown) => {
            setError(errorMessage(err, t("sportsTeams.saveFailed")));
            setSaving(false);
          });
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!valid} loading={saving}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <label className="block space-y-1">
          <span className="text-footnote font-medium">{t("sportsTeams.name")}</span>
          <NameField autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="block space-y-1">
          <span className="text-footnote font-medium">{t("sportsTeams.shortName")}</span>
          <TextField value={shortName} maxLength={200} onChange={(e) => setShortName(e.target.value)} />
        </label>
        <label className="block space-y-1">
          <span className="text-footnote font-medium">{t("sportsTeams.sport")}</span>
          <Select variant="form" className="w-full" value={sport} onChange={(e) => setSport(e.target.value)}>
            {!sport && <option value="">{t("sportsTeams.chooseSport")}</option>}
            {SPORTS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </label>
        <FormMessage error={error} />
      </div>
    </Modal>
  );
}

/** A team's create, edit and delete, each with Undo. */
function useTeamActions(reload: () => Promise<void>) {
  const { t } = useTranslation();
  const run = useUndoable(reload);
  return {
    create: async (body: { sport: SportId; name: string; shortName: string | null }) => {
      const made = await api.post(apiPath("/sports/teams", {}), body);
      await reload();
      return made;
    },
    edit: async (team: Team, body: { sport: SportId; name: string; shortName: string | null }) => {
      await api.patch(apiPath("/sports/teams/{id}", { id: team.id }), body);
      await run(
        async () => {},
        async () =>
          void (await api.patch(apiPath("/sports/teams/{id}", { id: team.id }), {
            sport: team.sport as SportId,
            name: team.name,
            shortName: team.shortName,
          })),
        t("sportsTeams.saved", { name: body.name }),
        t("sportsTeams.saveFailed"),
      );
    },
    remove: (team: Team, after?: (newId: string) => void) => {
      let removed: ApiResponse<"/sports/teams/{id}", "delete">["removed"] | null = null;
      return run(
        async () => {
          removed = (await api.delete(apiPath("/sports/teams/{id}", { id: team.id }))).removed;
        },
        async () => {
          if (!removed) return;
          const back = await api.post(apiPath("/sports/restore", {}), { kind: "team", removed });
          after?.(back.id);
        },
        t("sportsTeams.deleted", { name: team.name }),
        t("sportsTeams.deleteFailed"),
      );
    },
  };
}

function TeamList({ teams, reload }: { teams: Team[]; reload: () => Promise<void> }) {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const actions = useTeamActions(reload);
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<Team | "new" | null>(null);

  const rows = useMemo<ManageRow[]>(
    () =>
      teams
        .filter((x) => !query.trim() || matchesQuery(`${x.name} ${x.shortName ?? ""}`, query))
        .sort((a, b) => sportName(a.sport).localeCompare(sportName(b.sport)) || a.name.localeCompare(b.name))
        .map((x) => ({
          key: x.id,
          section: sportName(x.sport),
          primary: x.name,
          secondary: x.shortName ?? undefined,
          to: `/sports/teams/${x.id}`,
          linkState: backStateFor(location, t, t("nav.teams")),
          menu: [
            { label: t("sportsTeams.editTeam"), onSelect: () => setDialog(x) },
            { label: t("common.delete"), danger: true, onSelect: () => void actions.remove(x) },
          ],
        })),
    [teams, query, location, t, actions],
  );

  return (
    <div data-mode="sports">
      <PageHeader
        topLevel
        title={t("nav.teams")}
        actions={
          teams.length > 0 && (
            <div className="flex items-center gap-2">
              <SearchInput
                value={query}
                onChange={setQuery}
                placeholder={t("sportsTeams.searchTeams")}
                aria-label={t("sportsTeams.searchTeams")}
                className="w-56"
              />
              <Button size="sm" onClick={() => setDialog("new")}>
                {t("sportsTeams.newTeam")}
              </Button>
            </div>
          )
        }
      />
      <main className="p-page">
        {teams.length === 0 ? (
          <EmptyState
            title={t("sportsTeams.empty.title")}
            description={t("sportsTeams.empty.description")}
            action={{ label: t("sportsTeams.newTeam"), onClick: () => setDialog("new") }}
          />
        ) : rows.length === 0 ? (
          <ManageNoMatch text={t("sportsTeams.noTeamMatch")} />
        ) : (
          <div className="max-w-3xl">
            <ManageList rows={rows} label={t("nav.teams")} />
          </div>
        )}
      </main>
      {dialog && (
        <TeamDialog
          team={dialog === "new" ? null : dialog}
          onClose={() => setDialog(null)}
          onSave={async (body) => {
            if (dialog === "new") navigate(`/sports/teams/${(await actions.create(body)).id}`);
            else await actions.edit(dialog, body);
          }}
        />
      )}
    </div>
  );
}

type SeasonDialog = "new" | "rename" | null;

function TeamDetail({ team, reload }: { team: Team | null; reload: () => Promise<void> }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const menu = useDropdownMenu();
  const seasonMenu = useDropdownMenu();
  const teamActions = useTeamActions(reload);
  const seasons = useApiRoute(team ? apiPath("/sports/seasons", {}, { sport: team.sport as SportId }) : null);
  // "" is the places with no season; undefined, the newest season once seasons load.
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const seasonList: Season[] = seasons.data?.items ?? [];
  const seasonId = picked ?? seasonList[0]?.id ?? "";
  const season = seasonList.find((s) => s.id === seasonId) ?? null;
  const roster = useApiRoute(
    team && seasons.data ? apiPath("/sports/teams/{id}/roster", { id: team.id }, seasonId ? { seasonId } : {}) : null,
  );
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<"team" | "import" | SeasonDialog | RosterLine>(null);
  const after = async () => {
    await Promise.all([roster.reload(), seasons.reload()]);
  };
  const run = useUndoable(after);

  // Without a season the roster holds every place with none (rosterOf's null).
  const lines = useMemo(
    () => (roster.data?.roster ?? []).filter((l) => (seasonId ? true : l.seasonId === null)),
    [roster.data, seasonId],
  );

  if (!team)
    return (
      <EmptyState
        title={t("sportsTeams.notFound")}
        action={{ label: t("nav.teams"), onClick: () => navigate("/sports/teams") }}
      />
    );

  // Undo and edits put back a player already placed, so they never ask which player is meant.
  const put = (l: { name: string; number: string | null; position: string | null }, samePlayer = true) =>
    api.post(apiPath("/sports/teams/{id}/roster", { id: team.id }), { ...l, seasonId: seasonId || null, samePlayer });
  const takeOff = (lineId: string) => api.delete(apiPath("/sports/roster/{id}", { id: lineId }));

  const addLine = async (l: NewPlace, samePlayer: boolean): Promise<AddResult> => {
    const before = lines.find((x) => x.name.toLowerCase() === l.name.toLowerCase());
    let made: RosterLine;
    try {
      made = await put(l, samePlayer);
    } catch (err) {
      // Only another team's player has this name: the row asks whether it's them.
      if (err instanceof ApiError && err.code === "name_taken") return { suggestion: err.suggestion ?? null };
      toast.error(errorMessage(err, t("sportsTeams.roster.failed")));
      return false;
    }
    return run(
      async () => {},
      async () => {
        if (before) await put(before);
        else await takeOff(made.id);
      },
      t("sportsTeams.roster.added", { name: l.name }),
      t("sportsTeams.roster.failed"),
    );
  };

  const removeLine = (l: RosterLine) =>
    run(
      async () => void (await takeOff(l.id)),
      async () => void (await put(l)),
      t("sportsTeams.roster.removed", { name: l.name }),
      t("sportsTeams.roster.failed"),
    );

  const exportAs = (format: "lines" | "photomechanic" | "csv") => {
    menu.setOpenKey(null);
    const q = new URLSearchParams({ format, ...(seasonId ? { seasonId } : {}) });
    downloadFile(`/api/sports/teams/${team.id}/roster/export?${q}`, `${team.name}.txt`).catch((err: unknown) =>
      toast.error(errorMessage(err, t("sportsTeams.exportFailed"))),
    );
  };

  const removeSeason = (s: Season) => {
    let removed: ApiResponse<"/sports/seasons/{id}", "delete">["removed"] | null = null;
    return run(
      async () => {
        removed = (await api.delete(apiPath("/sports/seasons/{id}", { id: s.id }))).removed;
        setPicked(undefined);
      },
      async () => {
        if (!removed) return;
        const back = await api.post(apiPath("/sports/seasons", {}), {
          ...removed,
          sport: removed.sport as SportId,
        } as ApiBody<"/sports/seasons", "post">);
        setPicked(back.id);
      },
      t("sportsTeams.season.deleted", { name: s.name }),
      t("sportsTeams.season.failed"),
    );
  };

  const openImport = () => setEditing("import");
  const teamMenu = [
    {
      label: t("sportsTeams.editTeam"),
      onSelect: () => {
        menu.setOpenKey(null);
        setEditing("team");
      },
    },
    { label: t("sportsTeams.export.lines"), onSelect: () => exportAs("lines") },
    { label: t("sportsTeams.export.photomechanic"), onSelect: () => exportAs("photomechanic") },
    { label: t("sportsTeams.export.csv"), onSelect: () => exportAs("csv") },
    {
      label: t("sportsTeams.deleteTeam"),
      danger: true,
      onSelect: () => {
        menu.setOpenKey(null);
        void teamActions
          .remove(team, (id) => navigate(`/sports/teams/${id}`))
          .then((ok) => ok && navigate("/sports/teams"));
      },
    },
  ];
  const seasonItems = [
    {
      label: t("sportsTeams.season.new"),
      onSelect: () => {
        seasonMenu.setOpenKey(null);
        setEditing("new");
      },
    },
    ...(season
      ? [
          {
            label: t("sportsTeams.season.rename"),
            onSelect: () => {
              seasonMenu.setOpenKey(null);
              setEditing("rename");
            },
          },
          {
            label: t("sportsTeams.season.delete"),
            danger: true,
            onSelect: () => {
              seasonMenu.setOpenKey(null);
              void removeSeason(season);
            },
          },
        ]
      : []),
  ];

  const shown = lines.filter((l) => !query.trim() || matchesQuery(`${l.name} #${l.number ?? ""}`, query));
  const rows: ManageRow[] = shown.map((l) => ({
    key: l.id,
    primary: l.number ? `#${l.number} ${l.name}` : l.name,
    secondary: l.position ?? undefined,
    to: `/sports/players/${l.playerId}`,
    linkState: backStateFor(location, t, team.name),
    menu: [
      { label: t("sportsTeams.roster.edit"), onSelect: () => setEditing(l) },
      { label: t("sportsTeams.roster.remove"), danger: true, onSelect: () => void removeLine(l) },
    ],
  }));

  return (
    <div data-mode="sports">
      <PageHeader
        title={<span className="line-clamp-2 break-words">{team.name}</span>}
        backFallbackTo="/sports/teams"
        backLabel={t("nav.teams")}
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={openImport}>
              {t("sportsTeams.import.button")}
            </Button>
            <Menu
              open={menu.openKey !== null}
              onToggle={() => menu.setOpenKey(menu.openKey ? null : true)}
              menuRef={menu.ref}
              trigger="toolbar"
              className="relative"
            >
              <MenuPanel className="w-60">
                <MenuItems items={teamMenu} />
              </MenuPanel>
            </Menu>
          </div>
        }
      >
        <p className="break-words text-callout text-muted">
          {[sportName(team.sport), team.shortName].filter(Boolean).join(", ")}
        </p>
      </PageHeader>

      <main className="max-w-3xl space-y-4 p-page">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            label={t("sportsTeams.season.label")}
            value={seasonId}
            onChange={(e) => setPicked(e.target.value)}
            className="max-w-xs"
          >
            {seasonList.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
            <option value="">{t("sportsEvents.noSeason")}</option>
          </Select>
          <Menu
            open={seasonMenu.openKey !== null}
            onToggle={() => seasonMenu.setOpenKey(seasonMenu.openKey ? null : true)}
            menuRef={seasonMenu.ref}
            trigger="toolbar"
            className="relative"
          >
            <MenuPanel className="w-48">
              <MenuItems items={seasonItems} />
            </MenuPanel>
          </Menu>
          {lines.length > 8 && (
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder={t("sportsTeams.roster.search")}
              aria-label={t("sportsTeams.roster.search")}
              className="ml-auto w-56"
            />
          )}
        </div>

        <AddPlayerRow onAdd={addLine} />

        {roster.error && !roster.data ? (
          <EmptyState
            compact
            title={t("sportsTeams.roster.loadFailed")}
            error={roster.error}
            action={{ label: t("common.retry"), onClick: () => void roster.reload() }}
          />
        ) : !roster.data ? (
          <LoadingScreen />
        ) : lines.length === 0 ? (
          <EmptyState
            compact
            title={t("sportsTeams.roster.empty")}
            action={{ label: t("sportsTeams.import.button"), onClick: openImport }}
          />
        ) : rows.length === 0 ? (
          <ManageNoMatch text={t("sportsTeams.roster.noMatch")} />
        ) : (
          <ManageList rows={rows} label={t("sportsTeams.roster.label")} />
        )}
      </main>

      {editing === "team" && (
        <TeamDialog team={team} onClose={() => setEditing(null)} onSave={(body) => teamActions.edit(team, body)} />
      )}
      {editing === "import" && (
        <RosterImportDialog
          team={team}
          seasonId={seasonId || null}
          lines={lines}
          onClose={() => setEditing(null)}
          after={after}
        />
      )}
      {editing === "new" && (
        <RenameModal
          title={t("sportsTeams.season.new")}
          initialName=""
          onCancel={() => setEditing(null)}
          onSave={async (name) => {
            const { id } = await api.post(apiPath("/sports/seasons", {}), { sport: team.sport as SportId, name });
            setPicked(id);
            await run(
              async () => {},
              async () => {
                await api.delete(apiPath("/sports/seasons/{id}", { id }));
                setPicked(undefined);
              },
              t("sportsTeams.season.added", { name }),
              t("sportsTeams.season.failed"),
            );
            setEditing(null);
          }}
        />
      )}
      {editing === "rename" && season && (
        <RenameModal
          title={t("sportsTeams.season.rename")}
          initialName={season.name}
          onCancel={() => setEditing(null)}
          onSave={async (name) => {
            await api.patch(apiPath("/sports/seasons/{id}", { id: season.id }), { name });
            await run(
              async () => {},
              async () =>
                void (await api.patch(apiPath("/sports/seasons/{id}", { id: season.id }), { name: season.name })),
              t("sportsTeams.season.renamed", { name }),
              t("sportsTeams.season.failed"),
            );
            setEditing(null);
          }}
        />
      )}
      {editing && typeof editing === "object" && (
        <PlaceDialog
          line={editing}
          onClose={() => setEditing(null)}
          onSave={(next) =>
            run(
              async () => void (await put({ ...editing, ...next })),
              async () => void (await put(editing)),
              t("sportsTeams.roster.saved", { name: editing.name }),
              t("sportsTeams.roster.failed"),
            ).then(() => setEditing(null))
          }
        />
      )}
    </div>
  );
}

type NewPlace = { name: string; number: string | null; position: string | null };
/** Added, failed, or a name only another team's player has, with a distinct one to offer. */
type AddResult = boolean | { suggestion: string | null };

/** One line to add a player: number, name and position; Enter adds. */
function AddPlayerRow({ onAdd }: { onAdd: (l: NewPlace, samePlayer: boolean) => Promise<AddResult> }) {
  const { t } = useTranslation();
  const [number, setNumber] = useState("");
  const [name, setName] = useState("");
  const [position, setPosition] = useState("");
  const [saving, setSaving] = useState(false);
  const [clash, setClash] = useState<{ name: string; suggestion: string | null } | null>(null);
  const numberOk = !number.trim() || /^[0-9A-Za-z-]{1,8}$/.test(number.trim());
  const valid = name.trim() !== "" && numberOk;
  const add = (samePlayer: boolean) => {
    if (!valid) return;
    setSaving(true);
    const l = { name: name.trim(), number: number.trim() || null, position: position.trim() || null };
    void onAdd(l, samePlayer).then((out) => {
      setSaving(false);
      setClash(typeof out === "object" ? { name: l.name, ...out } : null);
      if (out === true) {
        setNumber("");
        setName("");
        setPosition("");
      }
    });
  };
  return (
    <div className="space-y-2">
      <form
        aria-label={t("sportsTeams.roster.add")}
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add(false);
        }}
      >
        <div className="w-24">
          <TextField
            size="sm"
            value={number}
            maxLength={8}
            aria-invalid={!numberOk}
            placeholder={t("sportsTeams.roster.number")}
            aria-label={t("sportsTeams.roster.number")}
            onChange={(e) => setNumber(e.target.value)}
          />
        </div>
        <div className="min-w-40 flex-1">
          <TextField
            size="sm"
            value={name}
            maxLength={200}
            placeholder={t("sportsTeams.roster.namePlaceholder")}
            aria-label={t("sportsTeams.name")}
            onChange={(e) => {
              setName(e.target.value);
              setClash(null);
            }}
          />
        </div>
        <div className="w-36">
          <TextField
            size="sm"
            value={position}
            maxLength={200}
            placeholder={t("sportsTeams.roster.position")}
            aria-label={t("sportsTeams.roster.position")}
            onChange={(e) => setPosition(e.target.value)}
          />
        </div>
        <Button type="submit" size="sm" disabled={!valid} loading={saving}>
          {t("sportsTeams.roster.add")}
        </Button>
      </form>
      {clash && (
        <div role="status" className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 break-words text-footnote text-muted">
            {t("sportsTeams.roster.nameTaken", { name: clash.name })}
          </p>
          <Button variant="secondary" size="sm" disabled={saving} onClick={() => add(true)}>
            {t("sportsTeams.roster.samePlayer")}
          </Button>
          {clash.suggestion && (
            <Button
              variant="secondary"
              size="sm"
              disabled={saving}
              onClick={() => {
                setName(clash.suggestion!);
                setClash(null);
              }}
            >
              {t("sportsTeams.roster.otherPlayer")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function PlaceDialog({
  line,
  onClose,
  onSave,
}: {
  line: RosterLine;
  onClose: () => void;
  onSave: (next: { number: string | null; position: string | null }) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [number, setNumber] = useState(line.number ?? "");
  const [position, setPosition] = useState(line.position ?? "");
  const [saving, setSaving] = useState(false);
  const numberOk = !number.trim() || /^[0-9A-Za-z-]{1,8}$/.test(number.trim());
  return (
    <Modal
      open
      onClose={onClose}
      title={line.name}
      onSubmit={(e) => {
        e.preventDefault();
        if (!numberOk) return;
        setSaving(true);
        void onSave({ number: number.trim() || null, position: position.trim() || null });
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!numberOk} loading={saving}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <label className="block space-y-1">
          <span className="text-footnote font-medium">{t("sportsTeams.roster.number")}</span>
          <TextField
            autoFocus
            value={number}
            maxLength={8}
            aria-invalid={!numberOk}
            onChange={(e) => setNumber(e.target.value)}
          />
        </label>
        <label className="block space-y-1">
          <span className="text-footnote font-medium">{t("sportsTeams.roster.position")}</span>
          <TextField value={position} maxLength={200} onChange={(e) => setPosition(e.target.value)} />
        </label>
      </div>
    </Modal>
  );
}
