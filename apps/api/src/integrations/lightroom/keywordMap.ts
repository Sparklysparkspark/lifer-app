// What a Lightroom keyword means in Lifer, by the product plan's rules. Pure: the caller looks up
// links, species and events first, so a re-read and its tests share one set of rules.
import { FACET_KEYS, LEGACY_FACETS, VEHICLE_FACETS, type Mode } from "@lifer/shared";

/** The keyword each kind of entity lives under, as `lightroom_catalogs.roots` keeps them. A root can
 *  be a path ("Animals > Birds") pointing at a keyword the person already keeps. */
export interface Roots {
  species: string;
  event: string;
  team: string;
  player: string;
  place: string;
}

// Lifer's own status keywords (Keywords.lua's STATUS_ROOT) carry nothing back.
export const STATUS_ROOT = "Lifer";

export interface Link {
  kind: "species" | "event" | "tag" | "place" | "status";
  entityId: string | null;
  tag: string | null;
  nameSeen: string;
}

export interface KeywordContext {
  roots: Roots;
  /** Keyword ids never read. */
  ignored: ReadonlySet<string>;
  modes: ReadonlySet<Mode>;
  links: ReadonlyMap<string, Link>;
  /** Lowercased names to the one species each matches. */
  species: ReadonlyMap<string, string>;
  /** Lowercased names to the user's event of that name (trips of kind `event` only). */
  events: ReadonlyMap<string, string>;
  /** Lowercased facets of the user's "Facet|value" tags to the facet as kept, which the feed writes as
   *  "Facet > value". */
  facets?: ReadonlyMap<string, string>;
}

export interface PhotoKeyword {
  uuid: string;
  /** Names from the top of the hierarchy down. */
  path: string[];
}

export type Mapped =
  | { kind: "species"; uuid: string; speciesId: string }
  | { kind: "event"; uuid: string; eventId: string | null; name: string }
  | { kind: "tag"; uuid: string; tag: string };

const parts = (root: string) =>
  root
    .split(">")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);

/** True when `path` sits below `root` (not the root keyword itself). */
function under(path: string[], root: string): boolean {
  const r = parts(root);
  return r.length > 0 && path.length > r.length && r.every((p, i) => path[i].trim().toLowerCase() === p);
}

// Facet keys by lowercase name: the fixed contract keys always, Vehicles' own and older spellings
// while Vehicles is on.
const CONTRACT = new Map(FACET_KEYS.map((f): [string, string] => [f.toLowerCase(), f]));
const VEHICLE = new Map<string, string>([
  ...VEHICLE_FACETS.map((f): [string, string] => [f.toLowerCase(), f]),
  ...Object.entries(LEGACY_FACETS).map(([old, now]): [string, string] => [old.toLowerCase(), now]),
]);

/** The facet a top-level keyword names; the person's own spelling wins. */
function facetNamed(name: string, ctx: KeywordContext): string | undefined {
  const key = name.trim().toLowerCase();
  return ctx.facets?.get(key) ?? (ctx.modes.has("vehicles") ? VEHICLE.get(key) : undefined) ?? CONTRACT.get(key);
}

// Events belong to the modes that aren't Wildlife; teams and players to Sports.
const eventsOn = (modes: ReadonlySet<Mode>) => [...modes].some((m) => m !== "wildlife");

/** One keyword's meaning, or null when it carries nothing (ignored, a place, a status, a root). */
export function mapKeyword(k: PhotoKeyword, ctx: KeywordContext): Mapped | null {
  if (ctx.ignored.has(k.uuid) || k.path.length === 0) return null;
  const leaf = k.path[k.path.length - 1].trim();
  const link = ctx.links.get(k.uuid);
  const { roots, modes } = ctx;
  if (link && link.nameSeen === leaf) {
    if (link.kind === "place" || link.kind === "status") return null;
    if (link.kind === "species" && link.entityId && modes.has("wildlife"))
      return { kind: "species", uuid: k.uuid, speciesId: link.entityId };
    if (link.kind === "event" && link.entityId && eventsOn(modes))
      return { kind: "event", uuid: k.uuid, eventId: link.entityId, name: leaf };
    if (link.kind === "tag" && link.tag) return { kind: "tag", uuid: k.uuid, tag: link.tag };
  }
  // A keyword renamed in Lightroom reads by its new name; an event or species link still holds.
  if (link?.kind === "event" && link.entityId && eventsOn(modes))
    return { kind: "event", uuid: k.uuid, eventId: link.entityId, name: leaf };
  if (link?.kind === "species" && link.entityId && modes.has("wildlife"))
    return { kind: "species", uuid: k.uuid, speciesId: link.entityId };
  if (!leaf || under(k.path, roots.place) || under(k.path, STATUS_ROOT)) return null;
  if (modes.has("wildlife") && under(k.path, roots.species)) {
    const speciesId = ctx.species.get(leaf.toLowerCase());
    // Never a new species: an unknown name stays a plain tag.
    return speciesId ? { kind: "species", uuid: k.uuid, speciesId } : { kind: "tag", uuid: k.uuid, tag: leaf };
  }
  if (eventsOn(modes) && under(k.path, roots.event))
    return { kind: "event", uuid: k.uuid, eventId: ctx.events.get(leaf.toLowerCase()) ?? null, name: leaf };
  // Facet keywords come back as the facet tags they were written from, whatever modes are on.
  const facets = ctx.facets ?? new Map<string, string>();
  if ((modes.has("sports") || facets.has("team")) && under(k.path, roots.team))
    return { kind: "tag", uuid: k.uuid, tag: `Team|${leaf}` };
  if ((modes.has("sports") || facets.has("player")) && under(k.path, roots.player))
    return { kind: "tag", uuid: k.uuid, tag: `Player|${leaf}` };
  const facet = k.path.length > 1 ? facetNamed(k.path[0], ctx) : undefined;
  if (facet) return { kind: "tag", uuid: k.uuid, tag: `${facet}|${leaf}` };
  // A root keyword on its own says nothing; anything else is a plain tag, as the catalogue import reads it.
  const own = k.path.map((p) => p.trim().toLowerCase()).join();
  const isRoot =
    [...Object.values(roots), STATUS_ROOT].some((r) => parts(r).join() === own) ||
    (k.path.length === 1 && facets.has(own));
  return isRoot ? null : { kind: "tag", uuid: k.uuid, tag: leaf };
}

/** The lowercased name to look a species up by, for an unlinked keyword under the species root. */
export function speciesNameOf(k: PhotoKeyword, ctx: Pick<KeywordContext, "roots" | "ignored" | "modes" | "links">) {
  if (ctx.ignored.has(k.uuid) || ctx.links.has(k.uuid) || !ctx.modes.has("wildlife")) return null;
  return under(k.path, ctx.roots.species) ? k.path[k.path.length - 1].trim().toLowerCase() || null : null;
}

export interface MappedPhoto {
  /** The last species keyword's species. */
  species: { uuid: string; speciesId: string } | null;
  /** Every event keyword, in the order Lightroom added them. */
  events: { uuid: string; eventId: string | null; name: string }[];
  tags: { uuid: string; tag: string }[];
}

export function mapPhoto(keywords: PhotoKeyword[], ctx: KeywordContext): MappedPhoto {
  const out: MappedPhoto = { species: null, events: [], tags: [] };
  for (const k of keywords) {
    const m = mapKeyword(k, ctx);
    if (m?.kind === "species") out.species = { uuid: m.uuid, speciesId: m.speciesId };
    else if (m?.kind === "event") {
      if (!out.events.some((e) => (e.eventId ?? e.name.toLowerCase()) === (m.eventId ?? m.name.toLowerCase())))
        out.events.push({ uuid: m.uuid, eventId: m.eventId, name: m.name });
    } else if (m?.kind === "tag" && !out.tags.some((t) => t.tag.toLowerCase() === m.tag.toLowerCase()))
      out.tags.push({ uuid: m.uuid, tag: m.tag });
  }
  return out;
}
