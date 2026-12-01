// The species vectors a phone ranks its own photos against, keyed by scientific name: every species
// the hub would offer without a region (downloaded packs, your species, your checklist additions),
// in the hub's active suggestion space. An index with a hash per species lets the phone fetch only
// what changed. Every route takes the "sync" scope or a device key ("companion").
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { pool } from "@lifer/core/db.js";
import { suggestionVectorKind } from "@lifer/core/species/embeddings.js";
import type { VectorSpace } from "@lifer/core/species/vectorSpaces.js";
import { requireScope } from "../auth/session.js";
import { Nullable, Open, replies, withSchemas } from "../lib/schema.js";
import { encodeVector } from "./searchModel.js";

const scope = requireScope("sync", ["companion"]);

// One query for the index and the batch. The set mirrors suggest.ts's libraryCandidateSet plus
// userAddedSpeciesIds (any region), and keeps what fetchSpeciesVectors keeps: a species with a
// photo to show and a vector in this space. $1 model, $2 text model, $3 user, $4 names or null.
// The hash covers everything a batch returns for the species, so it changes when any of it does.
function referenceSql(space: VectorSpace, withVectors: boolean): string {
  const galleryLicense = space.galleryTable === "species_reference_gallery_embeddings" ? "ge.license" : "NULL::text";
  return `
    WITH ids AS (
      SELECT ps.species_id FROM pack_species ps JOIN downloaded_packs dp ON dp.pack_id = ps.pack_id
      UNION SELECT species_id FROM user_species WHERE user_id = $3
      UNION SELECT species_id FROM region_species_user_added WHERE user_id = $3
    )
    SELECT DISTINCT ON (s.scientific_name) s.scientific_name AS name,
           left(md5(concat_ws('|', $1::text, $2::text, sre.computed_at, ste.computed_at, g.n, g.at, s.common_name,
                    s.genus, s.family, s.taxon_order, s.taxon_class, s.reference_license)), 16) AS hash
           ${
             withVectors
               ? `, s.common_name, s.genus, s.family, s.taxon_order, s.taxon_class, s.reference_license,
                  sre.embedding AS ref, ste.embedding AS text, gv.vectors AS gallery, gv.licenses AS gallery_licenses`
               : ""
           }
      FROM ids JOIN species s ON s.id = ids.species_id
      LEFT JOIN ${space.referenceTable} sre ON sre.species_id = s.id AND sre.model_version = $1
      LEFT JOIN ${space.textTable} ste ON ste.species_id = s.id AND ste.model_version = $2
      LEFT JOIN LATERAL (SELECT count(*)::int AS n, max(ge.computed_at) AS at FROM ${space.galleryTable} ge
                          WHERE ge.species_id = s.id AND ge.model_version = $1) g ON true
      ${
        withVectors
          ? `LEFT JOIN LATERAL (SELECT array_agg(ge.embedding ORDER BY ge.reference_photo_id) AS vectors,
                                       array_agg(${galleryLicense} ORDER BY ge.reference_photo_id) AS licenses
                                  FROM ${space.galleryTable} ge
                                 WHERE ge.species_id = s.id AND ge.model_version = $1) gv ON true`
          : ""
      }
     WHERE (s.reference_display_path IS NOT NULL OR s.reference_photo IS NOT NULL)
       AND (sre.species_id IS NOT NULL OR ste.species_id IS NOT NULL OR g.n > 0)
       AND ($4::text[] IS NULL OR s.scientific_name = ANY($4::text[]))
     ORDER BY s.scientific_name, s.id`;
}

const Index = Open({
  space: Nullable(Type.Enum(["id", "clip"])),
  modelVersion: Nullable(Type.String({ description: "A change means every stored vector is stale" })),
  species: Type.Array(Open({ name: Type.String(), hash: Type.String() })),
});

const Batch = Open({
  space: Nullable(Type.Enum(["id", "clip"])),
  modelVersion: Nullable(Type.String()),
  items: Type.Array(
    Open({
      name: Type.String(),
      hash: Type.String(),
      commonName: Nullable(Type.String()),
      genus: Nullable(Type.String()),
      family: Nullable(Type.String()),
      order: Nullable(Type.String()),
      taxonClass: Nullable(Type.String()),
      refLicense: Nullable(Type.String()),
      ref: Nullable(Type.String({ description: "Base64 of 768 little-endian float16 numbers" })),
      gallery: Type.Array(Type.String()),
      galleryLicenses: Type.Array(Nullable(Type.String())),
      text: Nullable(Type.String()),
    }),
  ),
});

async function activeSpace() {
  const active = await suggestionVectorKind(pool);
  if (!active) return null;
  return { space: active.space, kind: active.kind === "id-crop" ? ("id" as const) : ("clip" as const) };
}

export async function referenceRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.get(
    "/companion/v1/model/references",
    { preValidation: scope, schema: { response: replies(Index) } },
    async (request) => {
      const active = await activeSpace();
      if (!active) return { space: null, modelVersion: null, species: [] };
      const { space } = active;
      const res = await pool.query<{ name: string; hash: string }>(referenceSql(space, false), [
        space.modelVersion,
        space.textModelVersion,
        request.user!.id,
        null,
      ]);
      return { space: active.kind, modelVersion: space.modelVersion, species: res.rows };
    },
  );

  app.post(
    "/companion/v1/model/references",
    {
      preValidation: scope,
      schema: {
        body: Type.Object(
          {
            names: Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { minItems: 1, maxItems: 200 }),
          },
          { additionalProperties: false },
        ),
        response: replies(Batch),
      },
    },
    async (request) => {
      const active = await activeSpace();
      if (!active) return { space: null, modelVersion: null, items: [] };
      const { space } = active;
      const res = await pool.query(referenceSql(space, true), [
        space.modelVersion,
        space.textModelVersion,
        request.user!.id,
        request.body.names,
      ]);
      return {
        space: active.kind,
        modelVersion: space.modelVersion,
        items: res.rows.map((r) => ({
          name: r.name,
          hash: r.hash,
          commonName: r.common_name,
          genus: r.genus,
          family: r.family,
          order: r.taxon_order,
          taxonClass: r.taxon_class,
          refLicense: r.reference_license,
          ref: r.ref ? encodeVector(r.ref) : null,
          gallery: ((r.gallery ?? []) as number[][]).map(encodeVector),
          galleryLicenses: r.gallery_licenses ?? [],
          text: r.text ? encodeVector(r.text) : null,
        })),
      };
    },
  );
}
