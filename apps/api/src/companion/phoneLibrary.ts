// What a paired phone needs beyond the sync feeds: the photos of each smart album (the feeds carry
// only its rules), every album's cover as the desktop shows it, the reference photo of a species with none of the person's own,
// and a species' description and weekly chart. Routes take
// a device key ("companion"); a species goes by its scientific name with every character outside
// letters, digits and "-" turned into "_", the only form the desktop listener passes in a path.
import { existsSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { pool } from "@lifer/core/db.js";
import { downloadAndCacheImage } from "@lifer/core/species/lazyEnrich.js";
import { requireScope } from "../auth/session.js";
import { albumMembers, autoCover } from "../albums/routes.js";
import { AUTO_COVER_ORDER } from "../lib/bestPhotoOrder.js";
import { capturesFor, userModes } from "../lib/modes.js";
import { Nullable, Open, Uuid, replies, withSchemas } from "../lib/schema.js";
import { queueReferenceDownload, sendReferenceFile } from "../species/referencePhotos.js";
import { storedInatWeekly } from "../species/inatDistribution.js";
import { PORTRAITS_FIRST_SQL } from "@lifer/core/species/referencePortrait.js";

const scope = requireScope("sync", ["companion"]);
const NameParams = Type.Object({ id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,64}$" }) });
// The slug's "_" is LIKE's one-character wildcard, so the trigram index narrows the rows first.
const SLUG = "scientific_name LIKE $1 AND regexp_replace(scientific_name, '[^A-Za-z0-9-]', '_', 'g') = $1";

interface RefRow {
  id: string;
  display_path: string | null;
  thumb_path: string | null;
  photo_url: string | null;
  credit: string | null;
  license: string | null;
}

const findReference = async (slug: string): Promise<RefRow | undefined> =>
  (
    await pool.query<RefRow>(
      `SELECT id, reference_display_path AS display_path, reference_thumb_path AS thumb_path, reference_photo AS photo_url,
              reference_credit AS credit, reference_license AS license
         FROM species WHERE ${SLUG} AND (reference_photo IS NOT NULL OR reference_display_path IS NOT NULL) LIMIT 1`,
      [slug],
    )
  ).rows[0];

interface Notes {
  sections?: { bullets?: string[] }[];
  credit?: string | null;
  licence?: string | null;
}

const WIKIPEDIA = "Wikipedia contributors, CC BY-SA";

/** The text the desktop's species page leads with: the summary paragraph when there is one, else the
 *  description; with the credit line its licence asks for. */
export function aboutText(s: {
  description: string | null;
  description_credit: string | null;
  summary_notes: Notes | null;
}): { description: string | null; credit: string | null } {
  const sentences = (s.summary_notes?.sections ?? []).flatMap((x) => x.bullets ?? []);
  if (sentences.length) {
    const n = s.summary_notes!;
    return {
      // The summary's bullets are the paragraph's sentences, in reading order.
      description: sentences.map((x) => (/[.!?]$/.test(x) ? x : `${x}.`)).join(" "),
      credit: n.credit && n.licence ? `${n.credit}, ${n.licence}` : WIKIPEDIA,
    };
  }
  if (!s.description) return { description: null, credit: null };
  return {
    description: s.description,
    credit: /wikipedia/i.test(s.description_credit ?? "") ? WIKIPEDIA : s.description_credit,
  };
}

export async function phoneLibraryRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.get(
    "/companion/v1/albums/smart",
    {
      preValidation: scope,
      schema: {
        response: replies(
          Open({
            albums: Type.Array(Type.Object({ id: Type.String(), captureIds: Type.Array(Type.String()) })),
            covers: Type.Array(Type.Object({ id: Type.String(), coverPhotoId: Nullable(Type.String()) }), {
              description:
                "Every album's cover as the desktop shows it: the stored pick (the user's or Lifer's own), else Lifer's live choice",
            }),
          }),
        ),
      },
    },
    async (request) => {
      const userId = request.user!.id;
      const src = capturesFor(await userModes(userId));
      // Mirrors GET /albums without its clean-up writes: a pick whose capture is trashed, or that a
      // smart album's rules no longer match, gives way to the automatic cover.
      const rows = (
        await pool.query<{
          id: string;
          smart: boolean;
          picked: string | null;
          picked_capture: string | null;
          fallback: string | null;
        }>(
          `SELECT a.id, a.rules IS NOT NULL AS smart, cover_p.id AS picked, cover_p.capture_id AS picked_capture,
                  fallback.photo_id AS fallback
             FROM albums a
             LEFT JOIN LATERAL (
               SELECT p.id, c.id AS capture_id FROM photos p JOIN ${src} c ON c.id = p.capture_id WHERE p.id = a.cover_photo_id
             ) cover_p ON true
             LEFT JOIN LATERAL (
               SELECT c.current_photo_id AS photo_id FROM album_captures ac JOIN ${src} c ON c.id = ac.capture_id
                WHERE ac.album_id = a.id AND c.current_photo_id IS NOT NULL
                ORDER BY ${AUTO_COVER_ORDER} LIMIT 1
             ) fallback ON true
            WHERE a.user_id = $1 ORDER BY a.id`,
          [userId],
        )
      ).rows;
      const albums = [];
      const covers = [];
      for (const r of rows) {
        if (!r.smart) {
          covers.push({ id: r.id, coverPhotoId: r.picked ?? r.fallback });
          continue;
        }
        const items = await albumMembers(r.id, userId);
        albums.push({ id: r.id, captureIds: items.map((i) => i.capture_id) });
        const picked = r.picked && items.some((i) => i.capture_id === r.picked_capture) ? r.picked : null;
        covers.push({ id: r.id, coverPhotoId: picked ?? autoCover(items) });
      }
      return { albums, covers };
    },
  );

  app.get(
    "/companion/v1/reference/:id",
    {
      preValidation: scope,
      schema: {
        params: NameParams,
        response: replies(
          Open({
            credit: Nullable(Type.String()),
            license: Nullable(Type.String()),
            /** The species' other reference photos, as the desktop's species page shows them; each is
             *  fetched from /species/reference-gallery-photo/{id}/{thumb|display}. */
            gallery: Type.Array(
              Type.Object({
                id: Type.String(),
                credit: Nullable(Type.String()),
                focalX: Nullable(Type.Number()),
                focalY: Nullable(Type.Number()),
              }),
            ),
          }),
        ),
      },
    },
    async (request, reply) => {
      const r = await findReference(request.params.id);
      if (!r) return reply.code(404).send({ error: "Reference photo not found" });
      const gallery = await pool.query<{
        id: string;
        credit: string | null;
        focal_x: number | null;
        focal_y: number | null;
      }>(
        `SELECT p.id, p.credit, p.focal_x, p.focal_y FROM species_reference_photos p JOIN species s ON s.id = p.species_id
          WHERE p.species_id = $1 AND p.photo_url IS DISTINCT FROM s.reference_photo
          ORDER BY ${PORTRAITS_FIRST_SQL("p")}, p.sort_order LIMIT 12`,
        [r.id],
      );
      return {
        credit: r.credit,
        license: r.license,
        gallery: gallery.rows.map((g) => ({
          id: g.id,
          credit: g.credit,
          focalX: g.focal_x == null ? null : Number(g.focal_x),
          focalY: g.focal_y == null ? null : Number(g.focal_y),
        })),
      };
    },
  );

  // The species page's About text and its weekly observation chart, from what the hub already holds:
  // no live fetches, so a phone never waits on the internet through the desktop.
  app.get(
    "/companion/v1/species/:id/about",
    {
      preValidation: scope,
      schema: {
        params: NameParams,
        querystring: Type.Object(
          { region: Type.Optional(Uuid({ description: "The phone's region, preferred for the chart" })) },
          { additionalProperties: false },
        ),
        response: replies(
          Open({
            description: Nullable(Type.String()),
            descriptionCredit: Nullable(Type.String()),
            weeklyFrequency: Nullable(Type.Array(Type.Number(), { description: "52 weeks, or null without data" })),
            regionName: Nullable(Type.String({ description: "The region the weeks are counted in" })),
          }),
        ),
      },
    },
    async (request, reply) => {
      const species = (
        await pool.query<{
          id: string;
          description: string | null;
          description_credit: string | null;
          summary_notes: Notes | null;
        }>(`SELECT id, description, description_credit, summary_notes FROM species WHERE ${SLUG} LIMIT 1`, [
          request.params.id,
        ])
      ).rows[0];
      if (!species) return reply.code(404).send({ error: "Species not found" });
      const text = aboutText(species);
      const region = request.query.region ?? null;
      // The phone's region first, else the region that records it most, as the desktop page does.
      const row = (
        await pool.query<{ weekly_frequency: number[]; name: string }>(
          `SELECT rs.weekly_frequency, r.name FROM region_species rs JOIN regions r ON r.id = rs.region_id
            WHERE rs.species_id = $1 AND rs.weekly_frequency IS NOT NULL
            ORDER BY (rs.region_id = $2::uuid) IS TRUE DESC, rs.local_frequency DESC NULLS LAST LIMIT 1`,
          [species.id, region],
        )
      ).rows[0];
      // A hand-added species has no catalog weeks; iNaturalist's, when they were fetched for the region.
      const inat = !row && region ? await storedInatWeekly(species.id, region).catch(() => null) : null;
      const weeks = row?.weekly_frequency ?? inat?.weeklyFrequency ?? null;
      const some = !!weeks && weeks.some((v) => Number(v) > 0);
      return {
        description: text.description,
        descriptionCredit: text.credit,
        weeklyFrequency: some ? weeks!.map(Number) : null,
        regionName: some ? (row?.name ?? inat?.regionName ?? null) : null,
      };
    },
  );

  for (const kind of ["thumb", "display"] as const) {
    app.get(
      `/companion/v1/reference/:id/${kind}`,
      { preValidation: scope, schema: { params: NameParams } },
      async (request, reply) => {
        const r = await findReference(request.params.id);
        if (!r) return reply.code(404).send({ error: "Reference photo not found" });
        const file = kind === "thumb" ? r.thumb_path : r.display_path;
        if (file && existsSync(file)) return sendReferenceFile(request, reply, file, "Reference photo not found");
        // The file is not on this machine (a catalog seed built elsewhere): fetch it for next time.
        if (r.photo_url)
          void queueReferenceDownload(`species:${r.id}`, async () => {
            const got = await downloadAndCacheImage(r.photo_url!, r.id);
            if (got)
              await pool.query(
                `UPDATE species SET reference_display_path = $1, reference_thumb_path = $2 WHERE id = $3`,
                [got.displayPath, got.thumbPath, r.id],
              );
          });
        return reply.code(404).send({ error: "Reference photo not found" });
      },
    );
  }
}
