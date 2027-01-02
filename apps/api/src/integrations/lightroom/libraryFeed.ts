// New Lifer photos into Lightroom (the two-way plan's stages 4 and 5, and deletions across): which
// photos the plugin adds to the catalogue, which it rejects into "Deleted in" and back, and which
// photos go into the collections of the albums the person picked. State, not diffs: each list is
// what isn't written yet, so a lost or replayed batch can't drift. Desktop only, as the feed is.
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { SINGLE_USER_MODE } from "@lifer/core/config.js";
import { pool, withTransaction } from "@lifer/core/db.js";
import { requireScope } from "../../auth/session.js";
import { appName } from "../../lib/appBuild.js";
import { Nullable, Ok, Uuid, replies, withSchemas } from "../../lib/schema.js";
import { resolveOriginalPaths } from "../../storageVolumes/resolve.js";
import { pathKey, savedScope, within } from "./catalog.js";

// Per list per answer; the plugin asks again until every list is empty.
export const LIBRARY_PAGE = 200;

type Catalog = {
  catalog_uuid: string;
  path: string;
  keep_in_step: boolean;
  adds_since: Date | null;
  albums: string[];
  album_set: string | null;
  // Album id to its collection's Lightroom id; SET_KEY holds the collection set's.
  album_collections: Record<string, number>;
};

// Not a uuid, so never an album's id.
const SET_KEY = "set";

async function catalogOf(userId: string, catalog: string): Promise<Catalog | null> {
  const rows = (
    await pool.query<Catalog>(
      `SELECT catalog_uuid, path, adds_since, albums, album_set, album_collections, keep_in_step FROM lightroom_catalogs
       WHERE user_id = $1 ORDER BY updated_at DESC`,
      [userId],
    )
  ).rows;
  return rows.find((r) => r.catalog_uuid === catalog) ?? rows.find((r) => pathKey(r.path) === pathKey(catalog)) ?? null;
}

// The last word sync wrote for a field per photo of this catalogue.
const LAST = (field: string) => `(SELECT l.value FROM lightroom_sync_ledger l
   WHERE l.user_id = $1 AND l.catalog_uuid = $2 AND l.capture_id = c.id AND l.field = '${field}'
   ORDER BY l.id DESC LIMIT 1)`;

/** Photos imported since Keep in step was agreed that the catalogue doesn't have yet, each by one
 *  file (its RAW first) on a connected drive, inside the catalogue's chosen folders when it has some.
 *  `collections` are the chosen collections' Lightroom ids, for the plugin to keep the photo in scope. */
export async function newPhotos(userId: string, cat: Catalog, limit = LIBRARY_PAGE) {
  if (!cat.adds_since) return [];
  const scope = await savedScope(userId, cat.path);
  const folders = scope?.folders ?? [];
  const collections = scope?.collections ?? [];
  // A collection-only scope takes a photo filed beside photos it already holds.
  const known = collections.length
    ? new Set(
        (
          await pool.query<{ path: string }>(
            `SELECT path FROM lightroom_photos WHERE user_id = $1 AND catalog_uuid = $2`,
            [userId, cat.catalog_uuid],
          )
        ).rows.map((r) => pathKey(path.dirname(r.path))),
      )
    : null;
  // A photo found outside the scope is noted with the scope it was outside of, and looked at again
  // only once the scope changes.
  const outside = `outside:${createHash("sha1")
    .update(JSON.stringify([[...folders].sort(), !!scope?.subfolders, known ? [...known].sort() : null]))
    .digest("hex")}`;
  const rows = (
    await pool.query<{ id: string; ref: string; volume_id: string | null; volume_relative_path: string | null }>(
      `SELECT DISTINCT ON (c.id) c.id, o.ref, o.volume_id, o.volume_relative_path
       FROM library_captures c JOIN originals o ON o.capture_id = c.id AND o.ref_type = 'path'
       WHERE c.user_id = $1 AND c.created_at > $3
         AND NOT EXISTS (SELECT 1 FROM lightroom_photos lp WHERE lp.user_id = $1 AND lp.catalog_uuid = $2 AND lp.capture_id = c.id)
         AND (SELECT v IS NULL OR (v LIKE 'outside:%' AND v <> $4) FROM (SELECT ${LAST("add")} AS v) last_add)
       ORDER BY c.id, (o.kind = 'raw') DESC, o.ref`,
      [userId, cat.catalog_uuid, cat.adds_since, outside],
    )
  ).rows;
  const resolved = await resolveOriginalPaths(rows);
  const out: { captureId: string; path: string; collections: number[] }[] = [];
  const skipped: string[] = [];
  rows.forEach((r, i) => {
    const file = resolved[i].path;
    if (!resolved[i].connected || !file || out.length >= limit) return;
    const inScope = folders.length
      ? folders.some((f) =>
          scope!.subfolders ? within(f, file) : pathKey(path.dirname(file)) === pathKey(f).replace(/\/$/, ""),
        )
      : known
        ? known.has(pathKey(path.dirname(file)))
        : true;
    if (inScope) out.push({ captureId: r.id, path: file, collections });
    else skipped.push(r.id);
  });
  // Bookkeeping only: what the feed already looked at. One note per photo, replaced when the scope
  // changes, since the known folders in the fingerprint change often.
  if (skipped.length)
    await pool.query(
      `WITH gone AS (DELETE FROM lightroom_sync_ledger WHERE user_id = $1 AND catalog_uuid = $2
                       AND capture_id = ANY($5::uuid[]) AND field = 'add' AND value LIKE 'outside:%')
       INSERT INTO lightroom_sync_ledger (user_id, catalog_uuid, batch, capture_id, field, op, value, source)
       SELECT $1, $2, $3, id, 'add', 'set', $4, 'lifer' FROM unnest($5::uuid[]) AS id`,
      [userId, cat.catalog_uuid, randomUUID(), outside, skipped],
    );
  return out;
}

/** The catalogue's photos moved to Lifer's Trash since Keep in step was agreed and not yet rejected in
 *  Lightroom, and those back out of it that still are. */
export async function trashChanges(userId: string, cat: Catalog, limit = LIBRARY_PAGE) {
  if (!cat.adds_since) return { trashed: [], restored: [] };
  const rows = (
    await pool.query<{ id: string; path: string; trashed: boolean; prior: string | null }>(
      `SELECT c.id, lp.path, c.deleted_at IS NOT NULL AS trashed, ${LAST("trash_prior")} AS prior
       FROM lightroom_photos lp JOIN captures_all c ON c.id = lp.capture_id
       WHERE lp.user_id = $1 AND lp.catalog_uuid = $2
         AND (CASE WHEN c.deleted_at IS NOT NULL THEN c.deleted_at > $4 AND ${LAST("trash")} IS DISTINCT FROM '1'
                   ELSE ${LAST("trash")} = '1' END)
       ORDER BY c.updated_at, c.id LIMIT $3`,
      [userId, cat.catalog_uuid, limit, cat.adds_since],
    )
  ).rows;
  return {
    trashed: rows.filter((r) => r.trashed).map((r) => ({ captureId: r.id, path: r.path })),
    restored: rows
      .filter((r) => !r.trashed)
      .map((r) => ({ captureId: r.id, path: r.path, prior: r.prior === null ? null : Number(r.prior) })),
  };
}

/** Membership of the picked albums the catalogue's photos need added, and memberships sync carried
 *  that the album no longer has. */
export async function albumChanges(userId: string, cat: Catalog, limit = LIBRARY_PAGE) {
  if (cat.albums.length === 0) return { adds: [], removes: [] };
  const lastAlbum = `(SELECT l.op FROM lightroom_sync_ledger l
     WHERE l.user_id = $1 AND l.catalog_uuid = $2 AND l.capture_id = lp.capture_id AND l.field = 'album'
       AND l.value = a.id::text ORDER BY l.id DESC LIMIT 1)`;
  const rows = (
    await pool.query<{ capture_id: string; path: string; album_id: string; name: string; member: boolean }>(
      `SELECT lp.capture_id, lp.path, a.id AS album_id, a.name,
              EXISTS (SELECT 1 FROM album_captures ac WHERE ac.album_id = a.id AND ac.capture_id = lp.capture_id) AS member
       FROM lightroom_photos lp JOIN captures_all c ON c.id = lp.capture_id AND c.deleted_at IS NULL
       CROSS JOIN albums a
       WHERE lp.user_id = $1 AND lp.catalog_uuid = $2 AND a.user_id = $1 AND a.id = ANY($3::uuid[])
         AND (CASE WHEN EXISTS (SELECT 1 FROM album_captures ac WHERE ac.album_id = a.id AND ac.capture_id = lp.capture_id)
                   THEN ${lastAlbum} IS DISTINCT FROM 'add' ELSE ${lastAlbum} = 'add' END)
       ORDER BY lp.capture_id, a.id LIMIT $4`,
      [userId, cat.catalog_uuid, cat.albums, limit],
    )
  ).rows;
  const shape = (r: (typeof rows)[number]) => ({
    captureId: r.capture_id,
    path: r.path,
    albumId: r.album_id,
    name: r.name,
    collection: cat.album_collections[r.album_id] ?? null,
  });
  return { adds: rows.filter((r) => r.member).map(shape), removes: rows.filter((r) => !r.member).map(shape) };
}

const Photo = Type.Object({ captureId: Uuid(), path: Type.String() });
const AlbumPhoto = Type.Object({
  captureId: Uuid(),
  path: Type.String(),
  albumId: Uuid(),
  name: Type.String(),
  collection: Nullable(
    Type.Integer({ description: "The album's collection (Lightroom's id) when made before; rename it to `name`" }),
  ),
});
const Library = Type.Object({
  keepInStep: Type.Boolean({ description: "False: nothing comes until Keep in step is turned on" }),
  added: Type.Array(
    Type.Object({
      captureId: Uuid(),
      path: Type.String({ description: "The file to add to the catalogue" }),
      collections: Type.Array(Type.Integer(), {
        description: "The chosen collections' Lightroom ids; add the photo to the one its folder's photos sit in most",
      }),
    }),
  ),
  trashed: Type.Array(Photo, { description: "Moved to the app's Trash: reject it and add it to `deletedCollection`" }),
  restored: Type.Array(
    Type.Object({
      captureId: Uuid(),
      path: Type.String(),
      prior: Nullable(
        Type.Integer({ description: "The pick status before it was rejected; put back only while still rejected" }),
      ),
    }),
    { description: "Back out of the Trash: undo that" },
  ),
  deletedCollection: Type.String(),
  albumSet: Type.String({ description: "The collection set the picked albums' collections live in" }),
  albumSetCollection: Nullable(
    Type.Integer({ description: "That set (Lightroom's id) when made before; rename it to `albumSet`" }),
  ),
  albumAdds: Type.Array(AlbumPhoto),
  albumRemoves: Type.Array(AlbumPhoto, { description: "Only ever from the picked albums' own collections" }),
});
const AppliedBody = Type.Object(
  {
    catalog: Type.String({ minLength: 1, maxLength: 4096 }),
    added: Type.Optional(
      Type.Array(
        Type.Object(
          {
            captureId: Uuid(),
            path: Type.String({ minLength: 1, maxLength: 4096 }),
            imageUuid: Type.String({ minLength: 1, maxLength: 200 }),
          },
          { additionalProperties: false },
        ),
        { maxItems: LIBRARY_PAGE },
      ),
    ),
    skipped: Type.Optional(
      Type.Array(Uuid(), {
        maxItems: LIBRARY_PAGE,
        description: "Photos outside the catalogue's folders, never offered again",
      }),
    ),
    trash: Type.Optional(
      Type.Array(
        Type.Object(
          {
            captureId: Uuid(),
            trashed: Type.Boolean(),
            prior: Type.Optional(
              Type.Integer({ minimum: -1, maximum: 1, description: "Its pick status before it was rejected" }),
            ),
          },
          { additionalProperties: false },
        ),
        { maxItems: LIBRARY_PAGE * 2 },
      ),
    ),
    albumSetCollection: Type.Optional(Type.Integer({ description: "The albums' collection set (Lightroom's id)" })),
    albums: Type.Optional(
      Type.Array(
        Type.Object(
          {
            captureId: Uuid(),
            albumId: Uuid(),
            op: Type.Union([Type.Literal("add"), Type.Literal("remove")]),
            collection: Type.Optional(Type.Integer({ description: "The album's collection (Lightroom's id)" })),
          },
          { additionalProperties: false },
        ),
        { maxItems: LIBRARY_PAGE * 2 },
      ),
    ),
  },
  { additionalProperties: false },
);

export async function lightroomLibraryRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  const desktopOnly = () => `Keeping in step with Lightroom is for the ${appName()} desktop app.`;
  const notRead = () => `Read this catalogue in ${appName()} first (Settings > Import > Lightroom Classic).`;

  app.get(
    "/lightroom/v1/library",
    {
      preValidation: requireScope("userdata.read"),
      schema: {
        querystring: Type.Object({
          catalog: Type.String({
            minLength: 1,
            maxLength: 4096,
            description: "The .lrcat path or id of a catalogue the app has read",
          }),
        }),
        response: replies(Library),
      },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(400).send({ error: desktopOnly() });
      const userId = request.user!.id;
      const cat = await catalogOf(userId, request.query.catalog);
      if (!cat) return reply.code(404).send({ error: notRead(), code: "not_read" });
      const base = {
        deletedCollection: `Deleted in ${appName()}`,
        albumSet: cat.album_set ?? appName(),
        albumSetCollection: cat.album_collections[SET_KEY] ?? null,
      };
      if (!cat.keep_in_step)
        return { keepInStep: false, added: [], trashed: [], restored: [], albumAdds: [], albumRemoves: [], ...base };
      const [added, trash, albums] = await Promise.all([
        newPhotos(userId, cat),
        trashChanges(userId, cat),
        albumChanges(userId, cat),
      ]);
      return { keepInStep: true, added, ...trash, albumAdds: albums.adds, albumRemoves: albums.removes, ...base };
    },
  );

  app.post(
    "/lightroom/v1/library/applied",
    {
      preValidation: requireScope("userdata.write", [], { missingScope403: true }),
      schema: { body: AppliedBody, response: replies(Ok) },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE) return reply.code(400).send({ error: desktopOnly() });
      const userId = request.user!.id;
      const cat = await catalogOf(userId, request.body.catalog);
      if (!cat) return reply.code(404).send({ error: notRead(), code: "not_read" });
      const { added = [], skipped = [], trash = [], albums = [], albumSetCollection } = request.body;
      const batch = randomUUID();
      const ledger = [
        ...skipped.map((id) => ({ captureId: id, field: "add", op: "set", value: "skipped" })),
        ...trash.map((t) => ({ captureId: t.captureId, field: "trash", op: "set", value: t.trashed ? "1" : "0" })),
        // A restore puts back the person's own pick or rejection, not a blank flag.
        ...trash.flatMap((t) =>
          t.trashed && t.prior !== undefined
            ? [{ captureId: t.captureId, field: "trash_prior", op: "set", value: String(t.prior) }]
            : [],
        ),
        ...albums.map((a) => ({ captureId: a.captureId, field: "album", op: a.op, value: a.albumId })),
      ];
      await withTransaction(async (db) => {
        // Only the user's own photos; an added one is now a photo of this catalogue.
        await db.query(
          `INSERT INTO lightroom_photos (user_id, catalog_uuid, capture_id, image_uuid, path)
           SELECT $1, $2, v."captureId", v."imageUuid", v.path
           FROM jsonb_to_recordset($3::jsonb) AS v("captureId" uuid, "imageUuid" text, path text)
           JOIN captures_all c ON c.id = v."captureId" AND c.user_id = $1
           ON CONFLICT (user_id, catalog_uuid, capture_id) DO UPDATE SET image_uuid = EXCLUDED.image_uuid, path = EXCLUDED.path`,
          [userId, cat.catalog_uuid, JSON.stringify(added)],
        );
        await db.query(
          `INSERT INTO lightroom_sync_ledger (user_id, catalog_uuid, batch, capture_id, field, op, value, source)
           SELECT $1, $2, $3, v."captureId", v.field, v.op, v.value, 'lifer'
           FROM jsonb_to_recordset($4::jsonb) AS v("captureId" uuid, field text, op text, value text)
           JOIN captures_all c ON c.id = v."captureId" AND c.user_id = $1`,
          [userId, cat.catalog_uuid, batch, JSON.stringify(ledger)],
        );
        // Only the picked albums' collections are kept.
        const kept = Object.fromEntries([
          ...albums.flatMap((a) =>
            a.collection !== undefined && cat.albums.includes(a.albumId) ? [[a.albumId, a.collection]] : [],
          ),
          ...(albumSetCollection !== undefined ? [[SET_KEY, albumSetCollection]] : []),
        ]);
        if (Object.keys(kept).length)
          await db.query(
            `UPDATE lightroom_catalogs SET album_collections = album_collections || $3::jsonb
             WHERE user_id = $1 AND catalog_uuid = $2`,
            [userId, cat.catalog_uuid, JSON.stringify(kept)],
          );
      });
      return { ok: true };
    },
  );
}
