// Keep in step, Lifer to Lightroom: the photos of one catalogue that changed in Lifer, each with its
// whole synced state (confirmed species, event, tags, place) and the marks that changed since last
// sent, for the Lightroom plugin to write. The plugin posts back what it wrote; those ledger rows
// are what the next page (and the re-read) compare with. Desktop only, as the re-read is.
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import type { Mode, WriteRule } from "@lifer/shared";
import { SINGLE_USER_MODE } from "@lifer/core/config.js";
import { pool, withTransaction } from "@lifer/core/db.js";
import { requireScope } from "../../auth/session.js";
import { appName } from "../../lib/appBuild.js";
import { userModes } from "../../lib/modes.js";
import { Ok, Uuid, replies, withSchemas } from "../../lib/schema.js";
import { placesOfPhotos, type PlaceForPrivacy } from "../../places/placePrivacy.js";
import { photoPlaceForRegion } from "../../regions/photoPlace.js";
import { LIGHTROOM_SOURCE } from "../../captures/tagSources.js";
import { getFileWriteSettings } from "../../settings/fileWriteSettings.js";
import { getMetadataFields, getMetadataTemplate, sensitiveCapturesAmong } from "../../settings/metadataSettings.js";
import { captureTemplated } from "../../uploads/xmpSidecarSync.js";
import { pathKey } from "./catalog.js";
import type { Roots } from "./keywordMap.js";

export const FEED_PAGE = 200;
// Lightroom's own colour labels. Lifer's orange, gray, black and white have no counterpart (a
// stand-in would come back as the wrong label), so Lightroom's label is left as it is for those.
const LABELS = ["red", "yellow", "green", "blue", "purple", "none"] as const;
const LR_LABELS: ReadonlySet<string> = new Set(LABELS);
const KINDS = ["species", "event", "tag", "place"] as const;
type Kind = (typeof KINDS)[number];
type Value = { kind: Kind; value: string; name: string };
type Label = (typeof LABELS)[number];
// Lightroom's metadata keys for the templated fields file writes carry.
const TEXT_KEYS = ["title", "headline", "caption", "creator", "copyright", "provider", "rightsUsageTerms"] as const;
type TextKey = (typeof TEXT_KEYS)[number];
const gpsKey = (g: { latitude: number; longitude: number } | "none") =>
  g === "none" ? "" : `${g.latitude.toFixed(6)},${g.longitude.toFixed(6)}`;
const TS = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

// Opaque to the plugin: "<updated_at>|<capture id>", base64url.
export const encodeCursor = (time: string, id: string) => Buffer.from(`${time}|${id}`).toString("base64url");
export function decodeCursor(cursor: string): { time: string; id: string } | null {
  const [time, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  // Exactly the shape TS() writes, so a forged cursor can't reach Postgres as a bad value.
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(time ?? "") || !/^[0-9a-f-]{36}$/.test(id ?? "")) return null;
  return { time, id };
}

const ValueSchema = Type.Object(
  {
    kind: Type.Union([Type.Literal("species"), Type.Literal("event"), Type.Literal("tag"), Type.Literal("place")]),
    value: Type.String({
      minLength: 1,
      maxLength: 2000,
      description: "A species id, event id (an event's name in `drop`), tag, or place path",
    }),
    name: Type.String({
      minLength: 1,
      maxLength: 2000,
      description: "The keyword's name: a scientific name, event name, tag or place path",
    }),
  },
  { additionalProperties: false },
);
const Rating = Type.Integer({ minimum: 0, maximum: 5, description: "0 clears the rating" });
const Flag = Type.Union([Type.Literal("pick"), Type.Literal("reject"), Type.Literal("none")]);
const Label = Type.Union([
  Type.Literal("red"),
  Type.Literal("yellow"),
  Type.Literal("green"),
  Type.Literal("blue"),
  Type.Literal("purple"),
  Type.Literal("none"),
]);
const Gps = Type.Union(
  [
    Type.Object({
      latitude: Type.Number({ minimum: -90, maximum: 90 }),
      longitude: Type.Number({ minimum: -180, maximum: 180 }),
    }),
    Type.Literal("none"),
  ],
  { description: '"none" clears the coordinates' },
);
const TextKeySchema = Type.Union([
  Type.Literal("title"),
  Type.Literal("headline"),
  Type.Literal("caption"),
  Type.Literal("creator"),
  Type.Literal("copyright"),
  Type.Literal("provider"),
  Type.Literal("rightsUsageTerms"),
]);
const Text = Type.Object({
  key: TextKeySchema,
  value: Type.String({ minLength: 1, maxLength: 4000 }),
  rule: Type.Union(
    [Type.Literal("fillEmpty"), Type.Literal("replace"), Type.Literal("append"), Type.Literal("overwrite")],
    {
      description:
        "fillEmpty: only an empty field; replace: an empty field or the value last sent; append: after the field's own text; overwrite: always",
    },
  ),
  own: Type.Optional(Type.String({ description: "The value last sent for this field" })),
});
const Applied = Type.Object(
  {
    captureId: Uuid(),
    keywords: Type.Array(ValueSchema, { maxItems: 2000 }),
    drop: Type.Array(ValueSchema, { maxItems: 2000 }),
    rating: Type.Optional(Rating),
    flag: Type.Optional(Flag),
    label: Type.Optional(Label),
    gps: Type.Optional(Gps),
    text: Type.Optional(
      Type.Array(
        Type.Object({ key: TextKeySchema, value: Type.String({ maxLength: 4000 }) }, { additionalProperties: false }),
        { maxItems: TEXT_KEYS.length, description: "Templated fields now holding the value sent" },
      ),
    ),
  },
  { additionalProperties: false },
);
const Item = Type.Object({
  captureId: Uuid(),
  path: Type.String({ description: "The file as the catalogue has it" }),
  updatedAt: Type.String(),
  keywords: Type.Array(ValueSchema, { description: "Every value the photo holds now; add what's missing" }),
  drop: Type.Array(ValueSchema, { description: "Values sync carried that the photo no longer holds; remove them" }),
  rating: Type.Optional(Rating),
  flag: Type.Optional(Flag),
  label: Type.Optional(Label),
  gps: Type.Optional(Gps),
  text: Type.Optional(Type.Array(Text, { description: "Title, caption and credit templates, by Lightroom's key" })),
  place: Type.Optional(
    Type.Object(
      { country: Type.String(), state: Type.String(), name: Type.String() },
      { description: "Lightroom's location fields; an empty string clears one" },
    ),
  ),
});
const Page = Type.Object({
  keepInStep: Type.Boolean({ description: "False: Keep in step is off for this catalogue, so nothing comes" }),
  roots: Type.Object({
    species: Type.String(),
    event: Type.String(),
    team: Type.String(),
    player: Type.String(),
    place: Type.String(),
  }),
  items: Type.Array(Item),
  deleted: Type.Array(Uuid(), { description: "Photos deleted from Lifer since the cursor" }),
  cursor: Type.Union([Type.String(), Type.Null()], { description: "Post it back once this page is written" }),
  more: Type.Boolean(),
  paused: Type.Optional(
    Type.Literal(true, {
      description: "A page that would take many keywords off waits for the person to choose in the app; nothing comes",
    }),
  ),
  removalsApproved: Type.Optional(
    Type.Literal(true, { description: "The person chose in the app to take them off: write removals without asking" }),
  ),
});

/** A page held back for taking many keywords off, until the person chooses in the app. */
export type FeedPaused = { at: string; since: string | null; removals: number; approved: boolean };

type CatalogRow = {
  catalog_uuid: string;
  path: string;
  roots: Roots;
  keep_in_step: boolean;
  feed_cursor: string | null;
  feed_paused: FeedPaused | null;
};

/** The user's catalogue by its id or its .lrcat path, as the plugin knows it. */
async function catalogFor(userId: string, catalog: string): Promise<CatalogRow | null> {
  const rows = (
    await pool.query<CatalogRow>(
      `SELECT catalog_uuid, path, roots, keep_in_step, ${TS("feed_cursor")} AS feed_cursor, feed_paused
       FROM lightroom_catalogs WHERE user_id = $1 ORDER BY updated_at DESC`,
      [userId],
    )
  ).rows;
  return rows.find((r) => r.catalog_uuid === catalog) ?? rows.find((r) => pathKey(r.path) === pathKey(catalog)) ?? null;
}

const lower = (s: string) => s.toLowerCase();
const placePath = (p: { country: string | null; state: string | null } | null, label: string | null) =>
  [p?.country, p?.state, label].filter((s): s is string => !!s?.trim()).join(" > ");

/** One page of the catalogue's photos changed since `since` (else since the saved cursor). */
export async function feedPage(
  userId: string,
  cat: CatalogRow,
  since: { time: string; id: string } | null,
  limit: number,
) {
  const params: unknown[] = [userId, cat.catalog_uuid, limit + 1];
  let after = "";
  if (since) {
    params.push(since.time, since.id);
    after = `AND (GREATEST(c.updated_at, t.updated_at), c.id) > ($4::timestamptz, $5::uuid)`;
  } else if (cat.feed_cursor) {
    // Without the plugin's own cursor, photos at the saved time come again: writing them twice is harmless.
    params.push(cat.feed_cursor);
    after = `AND GREATEST(c.updated_at, t.updated_at) >= $4::timestamptz`;
  }
  const rows = (
    await pool.query<{
      id: string;
      path: string;
      ts: string;
      domain: Mode;
      species_id: string | null;
      identification_state: string;
      trip_id: string | null;
      trip_name: string | null;
      tags: string[];
      lightroom_players: string[];
      smart_tags_accepted: Record<string, string>;
      quality_rating: number | null;
      cull_verdict: string | null;
      cull_label: string | null;
      region_id: string | null;
      location_label: string | null;
      location_source: string | null;
      location_accuracy_m: number | null;
      lat: number | null;
      lon: number | null;
    }>(
      `SELECT c.id, lp.path, ${TS("GREATEST(c.updated_at, t.updated_at)")} AS ts, c.domain, c.species_id, c.identification_state,
              t.id AS trip_id, t.name AS trip_name, c.tags, c.smart_tags_accepted, c.quality_rating, c.cull_verdict,
              ARRAY(SELECT s.tag FROM capture_tag_sources s
                     WHERE s.capture_id = c.id AND s.source = '${LIGHTROOM_SOURCE}' AND s.state = 'confirmed'
                       AND s.tag LIKE 'Player|%'
                       AND NOT EXISTS (SELECT 1 FROM capture_tag_sources o WHERE o.capture_id = c.id AND o.tag = s.tag
                                         AND o.source <> s.source AND o.state = 'confirmed')) AS lightroom_players,
              c.cull_label, c.region_id, c.location_label, c.location_source,
              c.location_accuracy_m::float8 AS location_accuracy_m, c.lat::float8 AS lat, c.lon::float8 AS lon
       FROM lightroom_photos lp JOIN captures_all c ON c.id = lp.capture_id
       -- A renamed event is a change to its photos too.
       LEFT JOIN trips t ON t.id = c.trip_id AND t.kind = 'event'
       WHERE lp.user_id = $1 AND lp.catalog_uuid = $2 AND c.deleted_at IS NULL ${after}
       ORDER BY GREATEST(c.updated_at, t.updated_at), c.id LIMIT $3`,
      params,
    )
  ).rows;
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  const ids = page.map((r) => r.id);
  const sinceTime = since?.time ?? cat.feed_cursor;
  const deleted = (
    await pool.query<{ ref: string }>(
      `SELECT ref FROM sync_tombstones WHERE user_id = $1 AND kind = 'capture'
         AND ($2::timestamptz IS NULL OR deleted_at > $2::timestamptz) AND ref ~ '^[0-9a-f-]{36}$'
       ORDER BY deleted_at DESC LIMIT $3`,
      [userId, sinceTime, FEED_PAGE],
    )
  ).rows.map((r) => r.ref);
  const base = { keepInStep: true, roots: cat.roots, deleted };
  if (page.length === 0) return { ...base, items: [], cursor: since ? encodeCursor(since.time, since.id) : null, more };

  const modes = new Set(await userModes(userId));
  const eventsOn = [...modes].some((m) => m !== "wildlife");
  const { smartTags } = await getFileWriteSettings(userId);
  const saved = { template: await getMetadataTemplate(userId), fields: await getMetadataFields(userId) };
  // Coordinates of a sensitive species' photo stay out of Lightroom, as they do out of every share.
  const sensitive = await sensitiveCapturesAmong(
    userId,
    page.flatMap((r) => (r.species_id ? [{ capture_id: r.id, species_id: r.species_id, region_id: r.region_id }] : [])),
  );
  const [species, ledger, spots] = await Promise.all([
    pool.query<{ capture_id: string; id: string; name: string }>(
      `SELECT c.id AS capture_id, s.id, s.scientific_name AS name FROM captures_all c JOIN species s ON s.id = c.species_id
       WHERE c.id = ANY($1::uuid[]) AND c.domain = 'wildlife' AND c.identification_state = 'confirmed'
       UNION
       SELECT cs.capture_id, s.id, s.scientific_name FROM capture_species cs JOIN species s ON s.id = cs.species_id
       JOIN captures_all c ON c.id = cs.capture_id AND c.domain = 'wildlife' AND c.identification_state = 'confirmed'
       WHERE cs.capture_id = ANY($1::uuid[])`,
      [ids],
    ),
    // The last word on each value per photo: carried while that was an add, and each mark's last value sent.
    pool.query<{
      id: string;
      capture_id: string;
      field: string;
      value: string | null;
      op: string;
      name: string | null;
    }>(
      `SELECT l.id, l.capture_id, l.field, l.value, l.op,
              CASE WHEN l.field = 'species' THEN s.scientific_name WHEN l.field = 'event' THEN t.name END AS name
       FROM (SELECT DISTINCT ON (capture_id, field, CASE WHEN op = 'set' THEN '' ELSE lower(value) END)
                    id, capture_id, field, value, op
             FROM lightroom_sync_ledger
             WHERE user_id = $1 AND catalog_uuid = $2 AND capture_id = ANY($3::uuid[])
               AND (field IN ('species', 'event', 'event_keyword', 'tag', 'place', 'rating', 'flag', 'label', 'gps')
                    OR field LIKE 'text:%')
             ORDER BY capture_id, field, CASE WHEN op = 'set' THEN '' ELSE lower(value) END, id DESC) l
       LEFT JOIN species s ON l.field = 'species' AND s.id::text = l.value
       LEFT JOIN trips t ON l.field = 'event' AND t.id::text = l.value`,
      [userId, cat.catalog_uuid, ids],
    ),
    pool.query<PlaceForPrivacy>(
      `SELECT name, lat::float8 AS lat, lon::float8 AS lon, radius_m, geoprivacy, locality
       FROM saved_spots WHERE user_id = $1 AND geoprivacy = 'private'`,
      [userId],
    ),
  ]);
  const places = new Map<string, Awaited<ReturnType<typeof photoPlaceForRegion>>>();
  for (const r of page)
    if (r.region_id && !places.has(r.region_id)) places.set(r.region_id, await photoPlaceForRegion(pool, r.region_id));

  const templated = new Map<string, Awaited<ReturnType<typeof captureTemplated>>>();
  for (const r of page) templated.set(r.id, await captureTemplated(userId, r.id, saved));

  const items = page.map((r) => {
    const keywords: Value[] = species.rows
      .filter((s) => s.capture_id === r.id)
      .map((s) => ({ kind: "species", value: s.id, name: s.name }));
    if (eventsOn && r.trip_id && r.trip_name) keywords.push({ kind: "event", value: r.trip_id, name: r.trip_name });
    // Accepted smart tags only when the person writes them into files.
    const smart = smartTags ? new Set<string>() : new Set(Object.values(r.smart_tags_accepted ?? {}));
    // A player only Lightroom's People faces gave is already there: a keyword would echo it.
    const echo = new Set(r.lightroom_players);
    for (const t of r.tags) if (!smart.has(t) && !echo.has(t)) keywords.push({ kind: "tag", value: t, name: t });
    // A place marked private is never sent.
    const isPrivate = placesOfPhotos(spots.rows, [r]).length > 0;
    const region = !isPrivate && r.region_id ? (places.get(r.region_id) ?? null) : null;
    const place = isPrivate ? "" : placePath(region, r.location_label);
    if (place) keywords.push({ kind: "place", value: place, name: place });

    const own = ledger.rows.filter((l) => l.capture_id === r.id);
    const holds = new Set(keywords.map((k) => `${k.kind}|${lower(k.kind === "event" ? k.name : k.value)}`));
    const drop: Value[] = [];
    const seen = new Set<string>();
    // An event's keyword taken off since stays off, though the event itself was carried.
    const offAt = new Map(
      own
        .filter((l) => l.field === "event_keyword" && l.op === "remove" && l.value)
        .map((l) => [lower(l.value!), Number(l.id)]),
    );
    for (const l of own) {
      if (l.op !== "add" || !l.value) continue;
      if (l.field === "event" && l.name && (offAt.get(lower(l.name)) ?? 0) > Number(l.id)) continue;
      const kind: Kind | null =
        l.field === "event" || l.field === "event_keyword"
          ? "event"
          : KINDS.includes(l.field as Kind)
            ? (l.field as Kind)
            : null;
      // Events go by name: Lightroom's keyword is the name it was given.
      const name = l.field === "event" ? l.name : l.field === "species" ? l.name : l.value;
      if (!kind || !name) continue;
      const key = `${kind}|${lower(kind === "event" ? name : l.value)}`;
      if (holds.has(key) || seen.has(key)) continue;
      seen.add(key);
      drop.push({ kind, value: kind === "event" ? name : l.value, name });
    }

    // Marks go only when they differ from what was last sent; never cleared before one was sent.
    const sent = (field: string) => own.find((l) => l.field === field && l.op === "set")?.value;
    const mark = <T extends string | number>(field: string, now: T | null, none: T) => {
      const last = sent(field);
      const value = now ?? none;
      return last === undefined ? (value === none ? undefined : value) : last === String(value) ? undefined : value;
    };
    const lastPlace = own.find((l) => l.field === "place" && l.op === "add")?.value ?? null;
    const hidden = isPrivate || sensitive.has(r.id);
    const gpsNow = r.lat != null && r.lon != null ? { latitude: r.lat, longitude: r.lon } : ("none" as const);
    const gpsLast = sent("gps");
    const gps = hidden || gpsKey(gpsNow) === (gpsLast ?? "") ? undefined : gpsNow;
    const t = templated.get(r.id);
    const wants: { key: TextKey; value: string; rule: WriteRule | "overwrite" }[] = t
      ? [
          { key: "title", ...t.fields.title },
          { key: "headline", ...t.fields.headline },
          { key: "caption", ...t.fields.caption },
        ]
      : [];
    if (t?.credits) {
      const rule = t.credits.replaceExisting ? ("overwrite" as const) : ("fillEmpty" as const);
      wants.push(
        { key: "creator", value: t.credits.creator, rule },
        { key: "copyright", value: t.credits.copyright, rule },
        { key: "provider", value: t.credits.credit, rule },
        { key: "rightsUsageTerms", value: t.credits.usageTerms, rule },
      );
    }
    const text = wants.flatMap((w) => {
      const last = sent(`text:${w.key}`);
      if (w.rule === "off" || w.value === "" || last === w.value) return [];
      return [
        { key: w.key, value: w.value, rule: w.rule as Exclude<typeof w.rule, "off">, ...(last ? { own: last } : {}) },
      ];
    });
    return {
      captureId: r.id,
      path: r.path,
      updatedAt: r.ts,
      keywords,
      drop,
      rating: mark("rating", r.quality_rating, 0),
      flag: mark("flag", r.cull_verdict === "pick" || r.cull_verdict === "reject" ? r.cull_verdict : null, "none"),
      // A label Lightroom lacks is left alone there.
      label:
        r.cull_label && !LR_LABELS.has(r.cull_label) ? undefined : mark("label", r.cull_label as Label | null, "none"),
      gps,
      text: text.length ? text : undefined,
      place:
        place !== (lastPlace ?? "") && (place || lastPlace)
          ? {
              country: (region?.country ?? "").trim(),
              state: (region?.state ?? "").trim(),
              name: isPrivate ? "" : (r.location_label ?? "").trim(),
            }
          : undefined,
    };
  });
  const last = page[page.length - 1];
  return { ...base, items, cursor: encodeCursor(last.ts, last.id), more };
}

/** Records what the plugin wrote as ledger rows (source `lifer`) and moves the saved cursor on
 *  (left where it is without one). */
export async function recordApplied(
  userId: string,
  catalogUuid: string,
  cursor: { time: string } | null,
  photos: {
    captureId: string;
    keywords: Value[];
    drop: Value[];
    rating?: number;
    flag?: string;
    label?: string;
    gps?: { latitude: number; longitude: number } | "none";
    text?: { key: string; value: string }[];
  }[],
): Promise<void> {
  const batch = randomUUID();
  const rows: { captureId: string; field: string; op: string; value: string }[] = [];
  for (const p of photos) {
    for (const k of p.keywords) {
      rows.push({ captureId: p.captureId, field: k.kind, op: "add", value: k.value });
      if (k.kind === "event") rows.push({ captureId: p.captureId, field: "event_keyword", op: "add", value: k.name });
    }
    for (const k of p.drop)
      rows.push({
        captureId: p.captureId,
        field: k.kind === "event" ? "event_keyword" : k.kind,
        op: "remove",
        value: k.value,
      });
    for (const field of ["rating", "flag", "label"] as const)
      if (p[field] !== undefined) rows.push({ captureId: p.captureId, field, op: "set", value: String(p[field]) });
    if (p.gps !== undefined) rows.push({ captureId: p.captureId, field: "gps", op: "set", value: gpsKey(p.gps) });
    for (const t of p.text ?? [])
      rows.push({ captureId: p.captureId, field: `text:${t.key}`, op: "set", value: t.value });
  }
  await withTransaction(async (db) => {
    // Only this catalogue's own photos.
    await db.query(
      `INSERT INTO lightroom_sync_ledger (user_id, catalog_uuid, batch, capture_id, field, op, value, source)
       SELECT $1, $2, $3, v."captureId", v.field, v.op, v.value, 'lifer'
       FROM jsonb_to_recordset($4::jsonb) AS v("captureId" uuid, field text, op text, value text)
       JOIN lightroom_photos lp ON lp.user_id = $1 AND lp.catalog_uuid = $2 AND lp.capture_id = v."captureId"`,
      [userId, catalogUuid, batch, JSON.stringify(rows)],
    );
    if (cursor)
      await db.query(
        `UPDATE lightroom_catalogs SET feed_cursor = GREATEST(feed_cursor, $3::timestamptz)
         WHERE user_id = $1 AND catalog_uuid = $2`,
        [userId, catalogUuid, cursor.time],
      );
  });
}

/** The person's choice on a held page: take the keywords off (the plugin writes them next round
 *  without asking), or keep them, which settles every removal waiting since the plugin's cursor so
 *  none is asked again. The cursor isn't moved, so the plugin still writes those pages' other changes. */
export async function settleFeedPause(userId: string, catalogUuid: string, apply: boolean): Promise<boolean> {
  const cat = await catalogFor(userId, catalogUuid);
  if (!cat?.feed_paused || cat.catalog_uuid !== catalogUuid) return false;
  if (apply) {
    await pool.query(
      `UPDATE lightroom_catalogs SET feed_paused = feed_paused || '{"approved": true}' WHERE user_id = $1 AND catalog_uuid = $2`,
      [userId, catalogUuid],
    );
    return true;
  }
  let since = cat.feed_paused.since ? decodeCursor(cat.feed_paused.since) : null;
  for (;;) {
    const page = await feedPage(userId, cat, since, FEED_PAGE);
    const drops = page.items.filter((i) => i.drop.length > 0);
    if (drops.length)
      await recordApplied(
        userId,
        catalogUuid,
        null,
        drops.map((i) => ({ captureId: i.captureId, keywords: [], drop: i.drop })),
      );
    since = page.cursor ? decodeCursor(page.cursor) : null;
    if (!page.more || !since) break;
  }
  await pool.query(`UPDATE lightroom_catalogs SET feed_paused = NULL WHERE user_id = $1 AND catalog_uuid = $2`, [
    userId,
    catalogUuid,
  ]);
  return true;
}

const CatalogQuery = Type.String({ minLength: 1, maxLength: 4096, description: "The catalogue's .lrcat path or id" });

export async function lightroomFeedRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  const desktopOnly = () => `Keeping in step with Lightroom is for the ${appName()} desktop app.`;
  const notRead = () => `Read this catalogue in ${appName()} first (Settings > Import > Lightroom Classic).`;

  app.get(
    "/lightroom/v1/changes",
    {
      preValidation: requireScope("userdata.read"),
      schema: {
        querystring: Type.Object({
          catalog: CatalogQuery,
          since: Type.Optional(Type.String({ maxLength: 200, description: "`cursor` from the last page written" })),
          limit: Type.Optional(
            Type.Integer({
              minimum: 1,
              maximum: FEED_PAGE,
              description: `Page size, 1-${FEED_PAGE} (default ${FEED_PAGE})`,
            }),
          ),
        }),
        response: replies(Page),
      },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(400).send({ error: desktopOnly() });
      const userId = request.user!.id;
      const since = request.query.since ? decodeCursor(request.query.since) : null;
      if (request.query.since && !since) return reply.code(400).send({ error: "Invalid cursor" });
      const cat = await catalogFor(userId, request.query.catalog);
      if (!cat) return reply.code(404).send({ error: notRead(), code: "not_read" });
      if (!cat.keep_in_step)
        return { keepInStep: false, roots: cat.roots, items: [], deleted: [], cursor: null, more: false };
      if (cat.feed_paused && !cat.feed_paused.approved)
        return {
          keepInStep: true,
          paused: true as const,
          roots: cat.roots,
          items: [],
          deleted: [],
          cursor: null,
          more: false,
        };
      const page = await feedPage(userId, cat, since, request.query.limit ?? FEED_PAGE);
      return cat.feed_paused ? { ...page, removalsApproved: true as const } : page;
    },
  );

  app.post(
    "/lightroom/v1/changes/applied",
    {
      // An older plugin key lacks the scope; 403 tells it to connect again.
      preValidation: requireScope("userdata.write", [], { missingScope403: true }),
      schema: {
        body: Type.Object(
          {
            catalog: CatalogQuery,
            cursor: Type.String({ minLength: 1, maxLength: 200, description: "The page's `cursor`" }),
            photos: Type.Array(Applied, { maxItems: FEED_PAGE, description: "What was written, as the page sent it" }),
            more: Type.Optional(
              Type.Boolean({ description: "The page's `more`; the last page ends removals approved in the app" }),
            ),
          },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(400).send({ error: desktopOnly() });
      const userId = request.user!.id;
      const cursor = decodeCursor(request.body.cursor);
      if (!cursor) return reply.code(400).send({ error: "Invalid cursor" });
      const cat = await catalogFor(userId, request.body.catalog);
      if (!cat) return reply.code(404).send({ error: notRead(), code: "not_read" });
      await recordApplied(userId, cat.catalog_uuid, cursor, request.body.photos);
      if (cat.feed_paused?.approved && request.body.more !== true)
        await pool.query(`UPDATE lightroom_catalogs SET feed_paused = NULL WHERE user_id = $1 AND catalog_uuid = $2`, [
          userId,
          cat.catalog_uuid,
        ]);
      return { ok: true };
    },
  );

  app.post(
    "/lightroom/v1/changes/paused",
    {
      preValidation: requireScope("userdata.write", [], { missingScope403: true }),
      schema: {
        body: Type.Object(
          {
            catalog: CatalogQuery,
            cursor: Type.Optional(
              Type.String({ minLength: 1, maxLength: 200, description: "The last cursor written, if any" }),
            ),
            removals: Type.Integer({ minimum: 0, description: "How many keywords the page would take off" }),
          },
          { additionalProperties: false },
        ),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(400).send({ error: desktopOnly() });
      const userId = request.user!.id;
      const { cursor, removals } = request.body;
      if (cursor && !decodeCursor(cursor)) return reply.code(400).send({ error: "Invalid cursor" });
      const cat = await catalogFor(userId, request.body.catalog);
      if (!cat) return reply.code(404).send({ error: notRead(), code: "not_read" });
      const paused: FeedPaused = { at: new Date().toISOString(), since: cursor ?? null, removals, approved: false };
      await pool.query(`UPDATE lightroom_catalogs SET feed_paused = $3 WHERE user_id = $1 AND catalog_uuid = $2`, [
        userId,
        cat.catalog_uuid,
        JSON.stringify(paused),
      ]);
      return { ok: true };
    },
  );
}
