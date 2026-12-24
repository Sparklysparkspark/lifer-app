import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { pool } from "@lifer/core/db.js";
import { takenAtLocal } from "../captures/takenAtLocal.js";
import { requireScope } from "../auth/session.js";
import { replies, withSchemas } from "../lib/schema.js";
import { classifyShotTypes } from "./shotKinds.js";
import { statsSource } from "./overview.js";
import { viewModes } from "../lib/modes.js";
import { SHOT_ACTIONS, SHOT_FRAMINGS } from "@lifer/shared";
import { parseShutterSeconds } from "./shutter.js";
import { ArchiveHealth, GearSpeciesBreakdown, PhotographyDna, SpeciesPortfolio, YearComparison } from "./responses.js";

// Deeper stats views: species portfolio, library health, gear usage, year over year, and the
// "photography DNA" profile.
export async function statsInsightRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  // Per-species photo counts behind the leaderboard, one-and-done species, rating prompts and the
  // portfolio table. Every confirmed photo counts here, not only keepers.
  app.get(
    "/stats/species-portfolio",
    { preValidation: requireScope("stats.read"), schema: { response: replies(SpeciesPortfolio) } },
    async (request) => {
      const userId = request.user!.id;
      const res = await pool.query<{
        species_id: string;
        common_name: string | null;
        scientific_name: string;
        taxon_class: string;
        total_photos: number;
        rated_4_plus: number;
        best_rating: number | null;
        earliest_taken_at: string | null;
        latest_taken_at: string | null;
      }>(
        `SELECT s.id AS species_id, s.common_name, s.scientific_name, s.taxon_class,
              COUNT(*)::int AS total_photos,
              COUNT(*) FILTER (WHERE c.quality_rating >= 4)::int AS rated_4_plus,
              MAX(c.quality_rating) AS best_rating,
              MIN(c.taken_at)::text AS earliest_taken_at,
              MAX(c.taken_at)::text AS latest_taken_at
       FROM captures c
       JOIN species s ON s.id = c.species_id
       WHERE c.user_id = $1
       GROUP BY s.id, s.common_name, s.scientific_name, s.taxon_class`,
        [userId],
      );
      return {
        species: res.rows.map((r) => ({
          speciesId: r.species_id,
          commonName: r.common_name,
          scientificName: r.scientific_name,
          taxonClass: r.taxon_class,
          totalPhotos: r.total_photos,
          rated4Plus: r.rated_4_plus,
          bestRating: r.best_rating,
          earliestTakenAt: r.earliest_taken_at,
          latestTakenAt: r.latest_taken_at,
        })),
      };
    },
  );

  // Library health: how much is missing data a normal photo would have. Ratings, GPS and
  // one-photo species aren't counted, since none of them is a problem to fix.
  app.get(
    "/stats/archive-health",
    { preValidation: requireScope("stats.read"), schema: { response: replies(ArchiveHealth) } },
    async (request) => {
      const userId = request.user!.id;
      const { src } = statsSource(await viewModes(request))!;
      const res = await pool.query<{
        total: number;
        missing_date: number;
        missing_region: number;
      }>(
        `SELECT
         (SELECT COUNT(*) FROM ${src} c WHERE user_id = $1)::int AS total,
         (SELECT COUNT(*) FROM ${src} c WHERE user_id = $1 AND taken_at IS NULL)::int AS missing_date,
         (SELECT COUNT(*) FROM ${src} c WHERE user_id = $1 AND region_id IS NULL)::int AS missing_region`,
        [userId],
      );
      const row = res.rows[0];
      return {
        total: row.total,
        missingDate: row.missing_date,
        missingRegion: row.missing_region,
      };
    },
  );

  // Taxon breakdown of photos taken with a camera, a lens, or both.
  app.get(
    "/stats/gear-species-breakdown",
    {
      preValidation: requireScope("stats.read"),
      schema: {
        querystring: Type.Object({
          camera: Type.Optional(Type.String({ description: "Camera model, as in GET /stats" })),
          lens: Type.Optional(Type.String({ description: "Lens, as in GET /stats" })),
        }),
        response: replies(GearSpeciesBreakdown),
      },
    },
    async (request) => {
      const userId = request.user!.id;
      const { camera, lens } = request.query;
      if (!camera && !lens) return { breakdown: [] };
      const conditions = ["c.user_id = $1"];
      const params: unknown[] = [userId];
      if (camera) {
        params.push(camera);
        conditions.push(`c.camera_model = $${params.length}`);
      }
      if (lens) {
        params.push(lens);
        conditions.push(`c.lens = $${params.length}`);
      }
      const res = await pool.query<{ taxon_class: string; count: number }>(
        `SELECT s.taxon_class, COUNT(*)::int AS count
         FROM captures c JOIN species s ON s.id = c.species_id
         WHERE ${conditions.join(" AND ")}
         GROUP BY s.taxon_class ORDER BY count DESC`,
        params,
      );
      const total = res.rows.reduce((sum, r) => sum + r.count, 0);
      return {
        breakdown: res.rows.map((r) => ({
          taxonClass: r.taxon_class,
          count: r.count,
          percent: total > 0 ? Math.round((r.count / total) * 1000) / 10 : 0,
        })),
      };
    },
  );

  // Year over year: the library-wide numbers computed for each year side by side. Plain EXIF and
  // count aggregates only, so it stays fast over a whole year.
  const Year = (description: string) => Type.Integer({ minimum: 1, maximum: 9999, description });
  app.get(
    "/stats/year-comparison",
    {
      preValidation: requireScope("stats.read"),
      schema: {
        querystring: Type.Object({ yearA: Year("First year, e.g. 2025"), yearB: Year("Second year") }),
        response: replies(YearComparison),
      },
    },
    async (request) => {
      const userId = request.user!.id;
      const { yearA, yearB } = request.query;

      async function statsForYear(year: number) {
        const res = await pool.query<{
          species_count: number;
          photo_count: number;
          avg_focal_length: number | null;
          avg_iso: number | null;
        }>(
          `SELECT
             COUNT(DISTINCT species_id)::int AS species_count,
             COUNT(*)::int AS photo_count,
             AVG(focal_length_mm) AS avg_focal_length,
             AVG(iso) AS avg_iso
           FROM captures c
           WHERE user_id = $1 AND EXTRACT(YEAR FROM ${takenAtLocal("c")}) = $2`,
          [userId, year],
        );
        const row = res.rows[0];
        return {
          year,
          speciesCount: row.species_count,
          photoCount: row.photo_count,
          avgFocalLength: row.avg_focal_length != null ? Math.round(Number(row.avg_focal_length)) : null,
          avgIso: row.avg_iso != null ? Math.round(Number(row.avg_iso)) : null,
        };
      }

      const [a, b] = await Promise.all([statsForYear(yearA), statsForYear(yearB)]);
      return { a, b };
    },
  );

  // "Photography DNA": the taxa someone shoots, the kind of shot (portrait, flight, behavior,
  // habitat, by the same CLIP matching as best-by-category), and median focal length, shutter and
  // ISO (medians, so one outlier doesn't skew them).
  app.get(
    "/stats/photography-dna",
    { preValidation: requireScope("stats.read"), schema: { response: replies(PhotographyDna) } },
    async (request) => {
      const userId = request.user!.id;
      const modes = await viewModes(request);
      const { src, wildlife } = statsSource(modes)!;

      // Taxa are Wildlife's, so they stay on its captures.
      const taxonRes = wildlife
        ? await pool.query<{ taxon_class: string; count: number }>(
            `SELECT s.taxon_class, COUNT(*)::int AS count
             FROM captures c JOIN species s ON s.id = c.species_id
             WHERE c.user_id = $1 GROUP BY s.taxon_class ORDER BY count DESC`,
            [userId],
          )
        : { rows: [] };
      const taxonTotal = taxonRes.rows.reduce((sum, r) => sum + r.count, 0);

      const exifRes = await pool.query<{ focal_length_mm: string | null; shutter: string | null; iso: number | null }>(
        `SELECT focal_length_mm, shutter, iso FROM ${src} c WHERE user_id = $1`,
        [userId],
      );
      function median(values: number[]): number | null {
        if (values.length === 0) return null;
        const sorted = [...values].sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
      }
      const focalLengths = exifRes.rows
        .map((r) => (r.focal_length_mm != null ? Number(r.focal_length_mm) : null))
        .filter((v): v is number => v != null);
      const shutters = exifRes.rows
        .map((r) => (r.shutter != null ? parseShutterSeconds(r.shutter) : null))
        .filter((v): v is number => v != null);
      const isos = exifRes.rows.map((r) => r.iso).filter((v): v is number => v != null);

      // Each axis' shares are of the photos it has a reading for (those with a vector).
      const shotTypes = [...(await classifyShotTypes(userId, modes)).values()];
      const shares = <K extends string>(keys: readonly K[], of: (t: (typeof shotTypes)[number]) => K) =>
        keys.map((key) => {
          const count = shotTypes.filter((t) => of(t) === key).length;
          return { key, count, percent: shotTypes.length > 0 ? Math.round((count / shotTypes.length) * 1000) / 10 : 0 };
        });

      return {
        taxonBreakdown: taxonRes.rows.map((r) => ({
          taxonClass: r.taxon_class,
          count: r.count,
          percent: taxonTotal > 0 ? Math.round((r.count / taxonTotal) * 1000) / 10 : 0,
        })),
        actionBreakdown: shares(SHOT_ACTIONS, (t) => t.action),
        framingBreakdown: shares(SHOT_FRAMINGS, (t) => t.framing),
        medianFocalLengthMm: median(focalLengths),
        medianShutterSeconds: median(shutters),
        medianIso: median(isos),
      };
    },
  );
}
