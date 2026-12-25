import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { FACET_VALUE_MAX, VEHICLE_KINDS, facetValueProblem, type VehicleKind } from "@lifer/shared";
import { api, apiPath, type ApiResponse } from "../../api/client";
import Button from "../../components/Button";
import FormMessage from "../../components/FormMessage";
import Modal from "../../components/Modal";
import SearchInput from "../../components/SearchInput";
import Select from "../../components/Select";
import TextField from "../../components/TextField";
import { useSettings } from "../../hooks/useSettings";
import { useApiRoute } from "../../lib/resource";
import { errorMessage } from "../../lib/errorMessage";
import { formatNumber } from "../../lib/format";
import { confirmVehicle, detailOrder, facetLabel, kindLabel, typedCarNumber } from "./axes";

type Entry = ApiResponse<"/vehicles/catalog">["entries"][number];
type Scope = "photo" | "burst" | "event";
// The busy key while an Undo runs.
const UNDO = "undo";

// Levels a new entry can go under: a make, a maker or a family. Vessel types stay one level.
const TAKES_CHILDREN = new Set(["make", "manufacturer", "family"]);

/** Names what the photos show: a catalog entry (or a new one the user adds at any level), and
 *  details such as the event or car number. Each choice applies at once. Opened on one photo in
 *  the viewer, it also offers that photo's burst and event. */
export default function IdentifyVehicleDialog({
  captureIds,
  photo,
  onClose,
  onChanged,
}: {
  /** The selection, or the open photo. */
  captureIds: string[];
  photo?: { captureId: string; event: { id: string; name: string } | null; kind: VehicleKind | null };
  onClose: () => void;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const kinds = useSettings().settings?.vehicleKinds ?? [...VEHICLE_KINDS];
  const [query, setQuery] = useState("");
  const [q, setQ] = useState("");
  const [under, setUnder] = useState<Entry | null>(null);
  const [newKind, setNewKind] = useState<VehicleKind>(photo?.kind ?? kinds[0] ?? "car");
  const facets = detailOrder(photo?.kind);
  const [facet, setFacet] = useState(facets[0]);
  const [facetValue, setFacetValue] = useState("");
  const [scope, setScope] = useState<Scope>("burst");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{
    text: string;
    undo: () => Promise<unknown>;
    // A typed number's entry names this catalog entry: offered, not confirmed.
    offer?: { id: string; name: string };
  } | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setQ(query.trim()), 200);
    return () => clearTimeout(timer);
  }, [query]);
  const results = useApiRoute(q ? apiPath("/vehicles/catalog", {}, { q }) : null);
  const entries = (results.data?.entries ?? []).filter((e) => kinds.includes(e.kind));
  const exact = entries.some((e) => e.name.toLowerCase() === q.toLowerCase());

  // The burst as the viewer's other edits read it, and the event's vehicle photos.
  const scene = useApiRoute(photo ? apiPath("/captures/{id}/scene", { id: photo.captureId }) : null).data;
  const inBurst = new Set(scene?.burst ?? []);
  const burst = (scene?.scene ?? []).flatMap((b) => b.frames).filter((f) => inBurst.has(f.captureId));
  const event = useApiRoute(
    photo?.event && scope === "event" ? apiPath("/trips/{id}/photos", { id: photo.event.id }) : null,
  ).data?.items.filter((i) => i.domain === "vehicles");
  const effective: Scope = scope === "burst" && burst.length < 2 ? "photo" : scope;
  const ids =
    effective === "burst"
      ? burst.map((f) => f.captureId)
      : effective === "event"
        ? (event?.map((i) => i.captureId) ?? [])
        : captureIds;
  const waiting = ids.length === 0;

  async function run(key: string, work: () => Promise<typeof done>) {
    setBusy(key);
    setError(null);
    try {
      setDone(await work());
      onChanged();
    } catch (err) {
      setError(errorMessage(err, t("vehicles.identify.failed")));
    } finally {
      setBusy(null);
    }
  }

  const named = (name: string, undo: () => Promise<unknown>) => ({
    text: t("vehicles.identify.named", { name, count: ids.length, shown: formatNumber(ids.length) }),
    undo,
  });
  const confirm = (entry: { id: string; name: string }) =>
    run(entry.id, async () => named(entry.name, await confirmVehicle(ids, entry.id)));

  const addEntry = () =>
    run("new", async () => {
      const entry = await api.post("/vehicles/catalog", {
        kind: under?.kind ?? newKind,
        name: query.trim(),
        ...(under && { parentId: under.id }),
      });
      const undo = await confirmVehicle(ids, entry.id);
      setUnder(null);
      setQuery("");
      return named(entry.name, undo);
    });

  // Takes each tag off only the photos that lacked it.
  const untag = async (added: { tag: string; captureIds: string[] }[]) => {
    for (const a of added) if (a.captureIds.length) await api.delete("/captures/tags", a);
  };

  // =46= (or 46 in the Car field): the car number, with its driver, team and class from the event's
  // entry list. Across a burst or event, frames that have another car number keep theirs.
  const addCarNumber = (number: string) =>
    run("facet", async () => {
      const res = await api.post("/vehicles/photos/entry", { captureIds: ids, number });
      setFacetValue("");
      const text = t("vehicles.identify.entry", {
        tags: res.added.length
          ? [...new Set(res.added.map((a) => a.tag.slice(a.tag.indexOf("|") + 1)))].join(", ")
          : number,
        count: res.tagged.length,
        shown: formatNumber(res.tagged.length),
      });
      return {
        text: res.skipped
          ? `${text} ${t("vehicles.identify.entrySkipped", { count: res.skipped, shown: formatNumber(res.skipped) })}`
          : text,
        undo: () => untag(res.added),
        ...(res.subject && { offer: res.subject }),
      };
    });

  const valueProblem = facetValue.trim() ? facetValueProblem(facetValue) : null;
  const typed = typedCarNumber(facetValue, facet);
  const addFacet = () =>
    run("facet", async () => {
      const value = facetValue.trim();
      const tag = `${facet}|${value}`;
      const { added } = await api.patch("/captures/tags", { captureIds: ids, tags: [tag] });
      setFacetValue("");
      return {
        text: t("vehicles.identify.tagged", {
          facet: facetLabel(facet),
          value,
          count: ids.length,
          shown: formatNumber(ids.length),
        }),
        // Only the photos that lacked it lose it again.
        undo: async () => {
          if (added?.length) await api.delete("/captures/tags", { tag, captureIds: added });
        },
      };
    });

  return (
    <Modal
      open
      onClose={onClose}
      title={
        photo
          ? t("vehicles.identify.titleOne")
          : t("vehicles.identify.title", { count: ids.length, shown: formatNumber(ids.length) })
      }
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t("common.done")}
        </Button>
      }
    >
      <div className="space-y-section">
        {photo && (burst.length > 1 || photo.event) && (
          <Select
            variant="form"
            label={t("vehicles.identify.applyTo")}
            value={effective}
            onChange={(e) => setScope(e.target.value as Scope)}
          >
            <option value="photo">{t("vehicles.identify.scopePhoto")}</option>
            {burst.length > 1 && (
              <option value="burst">
                {t("vehicles.identify.scopeBurst", { count: burst.length, shown: formatNumber(burst.length) })}
              </option>
            )}
            {photo.event && (
              <option value="event">
                {event
                  ? t("vehicles.identify.scopeEvent", { count: event.length, shown: formatNumber(event.length) })
                  : t("vehicles.identify.scopeEventLoading")}
              </option>
            )}
          </Select>
        )}
        {effective === "event" && photo?.event && (
          <p className="text-footnote text-muted wrap-anywhere">{photo.event.name}</p>
        )}

        <section className="space-y-2">
          <h3 className="text-callout font-semibold text-ink">{t("vehicles.identify.what")}</h3>
          {under && (
            <p className="text-footnote text-muted wrap-anywhere">
              {t("vehicles.identify.under", { name: under.name })}{" "}
              <Button variant="link" size="sm" onClick={() => setUnder(null)}>
                {t("common.cancel")}
              </Button>
            </p>
          )}
          <SearchInput
            size="md"
            autoFocus
            value={query}
            onChange={setQuery}
            placeholder={under ? t("vehicles.identify.newName") : t("vehicles.identify.search")}
            aria-label={t("vehicles.identify.search")}
          />
          {!under && entries.length > 0 && (
            <ul className="max-h-64 overflow-y-auto rounded-control border border-line">
              {entries.map((e) => (
                <li key={e.id} className="flex items-center gap-2 border-b border-line px-2 py-1 last:border-b-0">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-auto! min-h-8 min-w-0 flex-1 justify-start py-1 text-left"
                    loading={busy === e.id}
                    disabled={busy !== null || waiting}
                    onClick={() => void confirm(e)}
                  >
                    <span className="min-w-0 wrap-anywhere">{e.name}</span>
                    {kinds.length > 1 && <span className="ml-2 shrink-0 text-muted">{kindLabel(e.kind)}</span>}
                  </Button>
                  {TAKES_CHILDREN.has(e.level) && (
                    <Button
                      variant="link"
                      size="sm"
                      className="shrink-0"
                      onClick={() => {
                        setUnder(e);
                        setQuery("");
                      }}
                    >
                      {t("vehicles.identify.addUnder")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {!under && q && results.data && entries.length === 0 && (
            <p className="text-footnote text-muted">{t("vehicles.identify.noMatch")}</p>
          )}
          {query.trim() && (under || (q && results.data && !exact)) && (
            <div className="flex flex-wrap items-center gap-2">
              {!under && kinds.length > 1 && (
                <Select
                  label={t("vehicles.identify.kind")}
                  value={newKind}
                  onChange={(e) => setNewKind(e.target.value as VehicleKind)}
                >
                  {kinds.map((k) => (
                    <option key={k} value={k}>
                      {kindLabel(k)}
                    </option>
                  ))}
                </Select>
              )}
              <Button
                variant="secondary"
                size="sm"
                className="h-auto! min-h-8 max-w-full py-1 text-left"
                loading={busy === "new"}
                disabled={busy !== null || waiting}
                onClick={() => void addEntry()}
              >
                <span className="min-w-0 wrap-anywhere">
                  {under
                    ? t("vehicles.identify.addChild", { name: query.trim(), parent: under.name })
                    : t("vehicles.identify.addRoot", { name: query.trim() })}
                </span>
              </Button>
            </div>
          )}
        </section>

        <section className="space-y-2">
          <h3 className="text-callout font-semibold text-ink">{t("vehicles.identify.details")}</h3>
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (typed) void addCarNumber(typed);
              else if (facetValue.trim() && !valueProblem) void addFacet();
            }}
          >
            <Select label={t("vehicles.identify.facet")} value={facet} onChange={(e) => setFacet(e.target.value)}>
              {facets.map((f) => (
                <option key={f} value={f}>
                  {facetLabel(f)}
                </option>
              ))}
            </Select>
            <TextField
              size="sm"
              className="min-w-0 flex-1 basis-40"
              value={facetValue}
              maxLength={FACET_VALUE_MAX}
              onChange={(e) => setFacetValue(e.target.value)}
              aria-label={t("vehicles.identify.facetValue", { facet: facetLabel(facet) })}
              placeholder={t("vehicles.identify.facetValue", { facet: facetLabel(facet) })}
            />
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              loading={busy === "facet"}
              disabled={busy !== null || waiting || !facetValue.trim() || (!!valueProblem && !typed)}
            >
              {t("vehicles.identify.addFacet")}
            </Button>
          </form>
          {valueProblem && !typed && <FormMessage error={t("vehicles.identify.noBar")} />}
          <p className="text-footnote text-muted">{t("vehicles.identify.codeHint")}</p>
        </section>
        {error ? (
          <FormMessage error={error} />
        ) : (
          done && (
            <div className="flex flex-wrap items-center gap-x-2">
              <FormMessage className="min-w-0 flex-1" success={done.text} />
              {done.offer && (
                <Button
                  variant="secondary"
                  size="sm"
                  className="h-auto! min-h-8 max-w-full py-1 text-left"
                  loading={busy === done.offer.id}
                  disabled={busy !== null}
                  onClick={() => void confirm(done.offer!)}
                >
                  <span className="min-w-0 wrap-anywhere">
                    {t("vehicles.identify.confirmOffer", { name: done.offer.name })}
                  </span>
                </Button>
              )}
              <Button
                variant="link"
                size="sm"
                disabled={busy !== null}
                onClick={() =>
                  void run(UNDO, async () => {
                    await done.undo();
                    return null;
                  })
                }
              >
                {t("common.undo")}
              </Button>
            </div>
          )
        )}
      </div>
    </Modal>
  );
}
