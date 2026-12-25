// Species identification for connected apps (the Lightroom Classic plugin): ranks a photo the way an
// import does, without importing it. The photo is a path on the same computer, or an uploaded copy
// that is deleted once ranked. Identifying writes no rows; /confirm only settles the species of photos
// Lifer already has, and never one the user confirmed in Lifer.
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { Type } from "typebox";
import { pool } from "@lifer/core/db.js";
import { assertAllowedPath, PathNotAllowedError } from "@lifer/core/lib/allowedPaths.js";
import { claimedPhotoFormat, isRawFile, sniffPhotoFormat } from "@lifer/core/uploads/formats.js";
import { computeEmbedding, suggestionVectorKind, suggestSpecies } from "@lifer/core/species/embeddings.js";
import { isTextModelDownloaded } from "@lifer/core/species/textEmbedding.js";
import { requireScope } from "../auth/session.js";
import { Nullable, Open, Uuid, replies, withSchemas } from "../lib/schema.js";
import { regionAt } from "../regions/regionAt.js";
import { matchSpeciesFromPath } from "../species/matchByFilename.js";
import { groupByScientificName, matchSpeciesByKeywords } from "../species/matchByKeywords.js";
import { indexLifer, matchOf, type LiferIndex, type MatchEntry } from "../integrations/lightroom/catalog.js";
import { checkSubject, unlessLikelyMatch, unsureWithoutAnimal } from "../species/wildlifeCheck.js";
import { confirmIdentifications } from "../captures/identification.js";
import { reassignCaptureSpecies } from "../captures/routes.js";
import { extractEmbeddedPreview, extractExif, readExifTags } from "../uploads/exif.js";
import { whileImporting } from "../uploads/preparedAhead.js";
import { NotWildlife, SpeciesSuggestion } from "../uploads/responses.js";
import { receiveMultipartFile, type ReceivedFile } from "../uploads/uploadSource.js";
import { prepareWorkingImage, type WorkingImage } from "../uploads/workingImage.js";
import { appName } from "../lib/appBuild.js";
import { userModes } from "../lib/modes.js";

// The read-only routes also take imports.write, so a plugin paired before `identify` existed works.
const IDENTIFY = requireScope("identify", ["imports.write"], { missingScope403: true });
const CONFIRM = requireScope("identify", [], { missingScope403: true });

const WALL_CLOCK = "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2})?";
const WallClock = (description = "Capture time on the camera's clock, YYYY-MM-DDTHH:MM:SS with no time zone") =>
  Type.String({ pattern: WALL_CLOCK, description });
const Hints = {
  lat: Type.Optional(Type.Number({ minimum: -90, maximum: 90, description: "Used when the file has no GPS" })),
  lon: Type.Optional(Type.Number({ minimum: -180, maximum: 180, description: "Used when the file has no GPS" })),
  takenAt: Type.Optional(
    WallClock("Capture time on the camera's clock, YYYY-MM-DDTHH:MM:SS with no time zone; used when the file has none"),
  ),
  isoCountryCode: Type.Optional(
    Type.String({ pattern: "^[A-Za-z]{2,3}$", description: "Where it was taken, when there's no GPS" }),
  ),
  country: Type.Optional(Type.String({ maxLength: 100, description: "Country name, when there's no code" })),
  state: Type.Optional(Type.String({ maxLength: 100, description: "State or province name" })),
  regionId: Type.Optional(Uuid({ description: "The place the user chose for photos with no place of their own" })),
  keywords: Type.Optional(
    Type.Array(Type.String({ maxLength: 200 }), {
      maxItems: 200,
      description: "The photo's keywords; one naming a species leads",
    }),
  ),
};
type HintValues = {
  lat?: number;
  lon?: number;
  takenAt?: string;
  isoCountryCode?: string;
  country?: string;
  state?: string;
  regionId?: string;
  keywords?: string[];
};

/** A region from place names: the country by its code or name, then its state or province. */
async function regionFromPlace(hints: HintValues): Promise<string | null> {
  const code = hints.isoCountryCode?.trim().toUpperCase() ?? "";
  const country = hints.country?.trim() ?? "";
  if (!code && !country) return null;
  // Countries carry their 2-letter code as ebird_region_code (provinces "CA-ON") and the 3-letter
  // one in external_codes. A province may sit under a group of provinces, hence two levels.
  const res = await pool.query<{ id: string; state_id: string | null }>(
    `WITH country AS (
       SELECT id FROM regions
        WHERE ebird_region_code !~ '-'
          AND (ebird_region_code = $1 OR $1 = ANY(external_codes) OR lower(name) = lower($2))
        ORDER BY (ebird_region_code = $1 OR $1 = ANY(external_codes)) DESC
        LIMIT 1)
     SELECT c.id,
            (SELECT s.id FROM regions s
              WHERE lower(s.name) = lower($3)
                AND (s.parent_id = c.id OR s.parent_id IN (SELECT g.id FROM regions g WHERE g.parent_id = c.id))
              LIMIT 1) AS state_id
       FROM country c`,
    [code, country, hints.state?.trim() ?? ""],
  );
  const row = res.rows[0];
  return row ? (row.state_id ?? row.id) : null;
}

/** The one species the photo's keywords, file name or folder name name, as reimport.ts reads them. */
async function speciesNamed(keywords: string[], file: string | null) {
  const named = [
    ...(keywords.length > 0 ? await matchSpeciesByKeywords(pool, keywords) : []),
    // Lightroom's path may be a Windows one on a Mac or Linux server.
    ...(file ? await matchSpeciesFromPath(pool, file.replace(/\\/g, "/")) : []),
  ];
  const byName = groupByScientificName(named);
  return byName.size === 1 ? [...byName.values()][0][0] : null;
}

const Identified = Open({
  suggestions: Type.Array(
    Open({
      ...SpeciesSuggestion.properties,
      newForLifeList: Type.Boolean({ description: "No photo of this species is on your life list yet" }),
    }),
    { description: "Best first, up to 5, as an import ranks them" },
  ),
  notWildlife: NotWildlife,
  // The species Lifer already has for this photo, when it has the photo.
  inLifer: Nullable(
    Open({
      speciesId: Uuid(),
      scientificName: Type.String(),
      commonName: Nullable(Type.String()),
      confirmed: Type.Boolean({ description: "Confirmed in Lifer, not only suggested" }),
    }),
  ),
  regionId: Nullable(
    Uuid({
      description: "The region ranked for, from the photo's GPS or Lifer's place for it; null ranks without one",
    }),
  ),
  takenAt: Nullable(Type.String({ description: "The capture time ranked with (camera clock)" })),
  // Names only: no face boxes or face data ever leave the app.
  players: Type.Optional(
    Type.Array(Type.Object({ name: Type.String() }, { additionalProperties: false }), {
      description: "With Sports on: the players named in this photo, when the app has it",
    }),
  ),
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CONFIRM = 500;
const ConfirmBody = Type.Object(
  {
    photos: Type.Array(
      Type.Object(
        {
          path: Type.String({ minLength: 1, maxLength: 4096, description: "The photo's file path" }),
          takenAt: Type.Optional(WallClock()),
          speciesId: Uuid(),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: MAX_CONFIRM },
    ),
  },
  { additionalProperties: false },
);
const ConfirmReply = Open({
  results: Type.Array(
    Open({
      path: Type.String(),
      status: Type.Enum(["confirmed", "changed", "differs", "not_in_lifer"], {
        description:
          "confirmed: Lifer had this species; changed: Lifer's own suggestion was replaced; differs: you confirmed another species in Lifer, left as it is; not_in_lifer: Lifer doesn't have the photo",
      }),
      captureId: Nullable(Uuid()),
      liferSpecies: Nullable(Type.String({ description: "With differs: the species Lifer has, common name first" })),
    }),
  ),
});

// Why a photo can't be identified, sent as { error, code } with the status.
interface Refusal {
  status: number;
  code: string;
  error: string;
}
export const MODELS_NOT_READY: Refusal = {
  status: 409,
  code: "models_not_ready",
  error: `${appName()}'s species-matching model isn't ready. Download it in ${appName()}'s Settings.`,
};
export const UNREADABLE: Refusal = {
  status: 415,
  code: "unreadable",
  error: `${appName()} can't read this file's format.`,
};
const MODE_OFF: Refusal = {
  status: 409,
  code: "mode_off",
  error: `Turn on Wildlife in ${appName()} to identify species.`,
};
const isRefusal = (err: unknown): err is Refusal => err === MODELS_NOT_READY || err === UNREADABLE || err === MODE_OFF;
// Ahead of the model check, so an account without Wildlife isn't sent to download a model it doesn't need.
// Sports alone still answers, with its players.
const identifyOff = async (userId: string) => {
  const modes = await userModes(userId);
  return !modes.includes("wildlife") && !modes.includes("sports");
};

/** The players named in the app's photo at `liferPath` (any mode), from its confirmed Player| tags. */
async function playersIn(userId: string, liferPath: string, takenAt?: string): Promise<{ name: string }[]> {
  const name = path.posix.basename(liferPath.replace(/\\/g, "/"));
  const rows = await pool.query<{
    ref: string;
    id: string;
    content_hash: string;
    taken_at: Date | null;
    tags: string[];
  }>(
    `SELECT o.ref, c.id, o.content_hash, c.taken_at, c.tags
       FROM originals o JOIN library_captures c ON c.id = o.capture_id
      WHERE o.user_id = $1 AND lower(regexp_replace(o.ref, '^.*[\\\\/]', '')) = lower($2)
      ORDER BY c.created_at, c.id`,
    [userId, name],
  );
  const photo = matchPhoto(photoIndex(rows.rows), liferPath, takenAt);
  return (photo?.tags ?? []).filter((t) => t.startsWith("Player|")).map((t) => ({ name: t.slice("Player|".length) }));
}

const wallClockDate = (s: string | undefined) => {
  const d = s ? new Date(`${s.slice(0, 19)}Z`) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

/** The photo's bytes as matching reads them: a RAW's embedded preview, else a working copy (inspect.ts). */
async function openPhoto(file: string, filename: string, mimetype: string | null) {
  if (await isRawFile(file, filename)) {
    const preview = await extractEmbeddedPreview(file).catch(() => null);
    return preview ? { bytes: preview, working: null } : null;
  }
  const format = (await sniffPhotoFormat(file)) ?? claimedPhotoFormat(mimetype, filename);
  if (!format) return null;
  const working: WorkingImage = await prepareWorkingImage(file, format);
  try {
    return { bytes: await readFile(working.inferencePath), working };
  } catch (err) {
    await working.release();
    throw err;
  }
}

/** Ranks one photo file. The file's own GPS and time win; the hints fill in what it lacks, then
 *  Lifer's own record of the photo at `liferPath` (Lightroom's path for it), when it has one. */
export async function identifyFile(
  userId: string,
  file: string,
  filename: string,
  mimetype: string | null,
  hints: HintValues,
  liferPath: string | null = null,
) {
  const modes = await userModes(userId);
  // Left out entirely with Sports off, so that answer is as it was.
  const players = modes.includes("sports")
    ? { players: liferPath ? await playersIn(userId, liferPath, hints.takenAt) : [] }
    : {};
  if (!modes.includes("wildlife"))
    return { suggestions: [], notWildlife: null, inLifer: null, regionId: null, takenAt: null, ...players };
  if (!(await suggestionVectorKind(pool).catch(() => null))) throw MODELS_NOT_READY;
  const opened = await openPhoto(file, filename, mimetype).catch(() => null);
  if (!opened) throw UNREADABLE;
  try {
    const exif = await extractExif(file, await readExifTags(file)).catch(() => null);
    const known = liferPath
      ? matchPhoto(photoIndex(await liferPhotosNamed(userId, [liferPath])), liferPath, hints.takenAt)
      : null;
    const hasGps = exif?.lat != null && exif.lon != null;
    const lat = hasGps ? exif.lat : (hints.lat ?? known?.lat ?? null);
    const lon = hasGps ? exif.lon : (hints.lon ?? known?.lon ?? null);
    const takenAt = exif?.localTakenAt ?? wallClockDate(hints.takenAt);
    // The photo's own place wins, then Lifer's record of it, then Lightroom's place names, then the
    // place the user chose for the run.
    const chosen = async () =>
      hints.regionId
        ? ((await pool.query<{ id: string }>(`SELECT id FROM regions WHERE id = $1`, [hints.regionId])).rows[0]?.id ??
          null)
        : null;
    const regionId =
      lat != null && lon != null
        ? ((await regionAt(lat, lon).catch(() => null))?.id ?? null)
        : (known?.region_id ?? (await regionFromPlace(hints)) ?? (await chosen()));
    let ranked = await suggestSpecies(pool, userId, opened.bytes, regionId, 5, takenAt);

    // The import's no-wildlife check: without an animal in view nothing is confident.
    const subject = isTextModelDownloaded()
      ? await computeEmbedding(opened.bytes)
          .then((embedding) => checkSubject(opened.bytes, embedding))
          .catch(() => null)
      : null;
    if (subject) {
      if (subject.invertebrate) ranked = unlessLikelyMatch(ranked);
      ranked = unsureWithoutAnimal(ranked, subject);
    }
    // A keyword, file name or folder naming one species is the user's own answer: it leads.
    const named = await speciesNamed((hints.keywords ?? []).map((k) => k.trim()).filter(Boolean), liferPath).catch(
      () => null,
    );
    if (named)
      ranked = [
        {
          id: named.id,
          scientific_name: named.scientific_name,
          common_name: named.common_name,
          score: 1,
          source: "keyword_tag",
          confident: true,
        },
        ...ranked.filter((s) => s.id !== named.id),
      ];

    const photographed = new Set(
      (
        await pool.query<{ species_id: string }>(
          `SELECT species_id FROM user_species WHERE user_id = $1 AND species_id = ANY($2) AND state = 'collected'`,
          [userId, ranked.map((s) => s.id)],
        )
      ).rows.map((r) => r.species_id),
    );
    return {
      suggestions: ranked.map((s) => ({ ...s, newForLifeList: !photographed.has(s.id) })),
      notWildlife: subject?.notWildlife ?? null,
      inLifer: known
        ? {
            speciesId: known.species_id,
            scientificName: known.scientific_name,
            commonName: known.common_name,
            confirmed: known.identification_state === "confirmed",
          }
        : null,
      regionId,
      takenAt: takenAt?.toISOString().slice(0, 19) ?? null,
      ...players,
    };
  } finally {
    await opened.working?.release();
  }
}

function refuse(reply: FastifyReply, err: unknown) {
  if (isRefusal(err)) return reply.code(err.status).send({ error: err.error, code: err.code });
  throw err;
}

interface LiferPhoto {
  ref: string;
  id: string;
  content_hash: string;
  taken_at: Date | null;
  species_id: string;
  identification_state: string;
  species_name: string;
  scientific_name: string;
  common_name: string | null;
  lat: number | null;
  lon: number | null;
  region_id: string | null;
}

/** The user's photos whose file names match these paths' names, for matchPhoto. */
async function liferPhotosNamed(userId: string, paths: string[]): Promise<LiferPhoto[]> {
  const names = [...new Set(paths.map((p) => path.posix.basename(p.replace(/\\/g, "/"))))];
  const res = await pool.query<LiferPhoto>(
    `SELECT o.ref, c.id, o.content_hash, c.taken_at, c.species_id, c.identification_state,
            COALESCE(s.common_name, s.scientific_name) AS species_name, s.scientific_name, s.common_name,
            c.lat::float8 AS lat, c.lon::float8 AS lon, c.region_id
       FROM originals o JOIN captures c ON c.id = o.capture_id JOIN species s ON s.id = c.species_id
      WHERE o.user_id = $1 AND lower(regexp_replace(o.ref, '^.*[\\\\/]', ''))
            = ANY(SELECT lower(n) FROM unnest($2::text[]) n)
      ORDER BY c.created_at, c.id`,
    // Postgres lowers both sides: its lower() can differ from JS for non-ASCII under a C locale.
    [userId, names],
  );
  return res.rows;
}

type Row = { ref: string; id: string; content_hash: string; taken_at: Date | null };

/** Candidates indexed for matchPhoto, the same way the catalogue import matches. */
export const photoIndex = <T extends Row>(candidates: T[]) =>
  indexLifer(
    candidates.map((row) => ({
      captureId: row.id,
      ref: row.ref,
      contentHash: row.content_hash,
      takenAtMs: row.taken_at?.getTime() ?? null,
      row,
    })),
  );

/** Lifer's photo for a Lightroom file, by the catalogue import's rule (catalog.ts matchOf).
 *  Hidden and trashed photos are left out. */
export const matchPhoto = <T extends Row>(index: LiferIndex<MatchEntry & { row: T }>, file: string, takenAt?: string) =>
  matchOf(index, file, takenAt)?.lifer.row ?? null;

export async function identifyRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.post(
    "/imports/v1/identify",
    {
      preValidation: IDENTIFY,
      schema: {
        body: Type.Object(
          { path: Type.String({ minLength: 1, maxLength: 4096, description: "Absolute file path" }), ...Hints },
          { additionalProperties: false },
        ),
        response: replies(Identified),
      },
    },
    async (request, reply) => {
      if (await identifyOff(request.user!.id)) return refuse(reply, MODE_OFF);
      const { path: sent, ...hints } = request.body;
      if (!path.isAbsolute(sent)) return reply.code(400).send({ error: "path must be an absolute file path" });
      let file: string;
      try {
        file = assertAllowedPath(sent);
      } catch (err) {
        if (err instanceof PathNotAllowedError)
          return reply.code(403).send({ error: err.message, code: "path_not_allowed" });
        throw err;
      }
      const info = await stat(file).catch(() => null);
      if (!info?.isFile())
        return reply.code(404).send({ error: `${appName()} can't see that file.`, code: "file_not_found" });
      return whileImporting(() => identifyFile(request.user!.id, file, path.basename(file), null, hints, sent)).catch(
        (err) => refuse(reply, err),
      );
    },
  );

  // Multipart: a `file` part plus the Hints as fields (keywords one per line) and path, Lightroom's
  // path for the photo. The copy is deleted after.
  app.post(
    "/imports/v1/identify/upload",
    { preValidation: IDENTIFY, schema: { response: replies(Identified) } },
    async (request, reply) => {
      if (await identifyOff(request.user!.id)) return refuse(reply, MODE_OFF);
      let received: ReceivedFile | null = null;
      const fields: Record<string, string> = {};
      try {
        for await (const part of request.parts()) {
          if (part.type === "file") {
            if (received) part.file.resume();
            else received = await receiveMultipartFile(part);
          } else fields[part.fieldname] = String(part.value);
        }
        if (!received) return reply.code(400).send({ error: "No file uploaded" });
        const number = (v: string | undefined, limit: number) => {
          const n = v === undefined || v === "" ? NaN : Number(v);
          return Number.isFinite(n) && Math.abs(n) <= limit ? n : undefined;
        };
        const text = (v: string | undefined, max: number) => (v && v.length <= max ? v : undefined);
        const hints: HintValues = {
          lat: number(fields.lat, 90),
          lon: number(fields.lon, 180),
          takenAt: wallClockDate(fields.takenAt) ? fields.takenAt : undefined,
          isoCountryCode: /^[A-Za-z]{2,3}$/.test(fields.isoCountryCode ?? "") ? fields.isoCountryCode : undefined,
          country: text(fields.country, 100),
          state: text(fields.state, 100),
          regionId: UUID_RE.test(fields.regionId ?? "") ? fields.regionId : undefined,
          // One keyword per line.
          keywords: (fields.keywords ?? "")
            .split("\n")
            .filter((k) => k.length > 0 && k.length <= 200)
            .slice(0, 200),
        };
        const photo = received;
        return await whileImporting(() =>
          identifyFile(
            request.user!.id,
            photo.path,
            photo.filename ?? "",
            photo.mimetype,
            hints,
            // Lightroom's path for the photo, so Lifer can use its own record of it.
            fields.path && fields.path.length <= 4096 ? fields.path : null,
          ),
        ).catch((err) => refuse(reply, err));
      } finally {
        await received?.finish(false);
      }
    },
  );

  // The countries the user downloaded, for "Where were these taken?" when photos carry no place.
  app.get(
    "/imports/v1/identify/places",
    {
      preValidation: IDENTIFY,
      schema: { response: replies(Type.Object({ places: Type.Array(Open({ id: Uuid(), name: Type.String() })) })) },
    },
    async () => {
      const res = await pool.query<{ id: string; name: string }>(
        `SELECT DISTINCT r.id, r.name FROM downloaded_packs dp JOIN regions r ON r.name = dp.region
          WHERE r.ebird_region_code !~ '-'
          ORDER BY r.name`,
      );
      return { places: res.rows };
    },
  );

  app.post(
    "/imports/v1/identify/confirm",
    { preValidation: CONFIRM, schema: { body: ConfirmBody, response: replies(ConfirmReply) } },
    async (request, reply) => {
      const userId = request.user!.id;
      const { photos } = request.body;
      const known = await pool.query<{ id: string }>(`SELECT id FROM species WHERE id = ANY($1)`, [
        [...new Set(photos.map((p) => p.speciesId))],
      ]);
      const knownIds = new Set(known.rows.map((r) => r.id));
      if (photos.some((p) => !knownIds.has(p.speciesId)))
        return reply.code(400).send({ error: "Unknown species", code: "unknown_species" });

      const candidates = photoIndex(
        await liferPhotosNamed(
          userId,
          photos.map((p) => p.path),
        ),
      );
      const results = [];
      for (const photo of photos) {
        const match = matchPhoto(candidates, photo.path, photo.takenAt);
        if (!match) {
          results.push({ path: photo.path, status: "not_in_lifer" as const, captureId: null, liferSpecies: null });
          continue;
        }
        let status: "confirmed" | "changed" | "differs" = "confirmed";
        if (match.species_id === photo.speciesId) await confirmIdentifications(pool, userId, [match.id]);
        else if (match.identification_state === "suggested") {
          const moved = await reassignCaptureSpecies(userId, match.id, photo.speciesId, request.log);
          if (!moved.ok) return reply.code(moved.status).send({ error: moved.error });
          match.species_id = photo.speciesId;
          match.identification_state = "confirmed";
          status = "changed";
        } else status = "differs";
        results.push({
          path: photo.path,
          status,
          captureId: match.id,
          liferSpecies: status === "differs" ? match.species_name : null,
        });
      }
      return { results };
    },
  );
}
