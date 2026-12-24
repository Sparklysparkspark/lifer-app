// Response schemas for the trip routes. They document the answer in the OpenAPI document and type
// the web app's calls; fields not listed still pass through.
import { Type } from "typebox";
import { MODES } from "@lifer/shared";
import { DateTime, NumberLike, Nullable, Open, Uuid, jobStatusFields } from "../lib/schema.js";
import { CollectionItems } from "../collection/responses.js";
import { CullMarks, Invertebrate, NotWildlife, SpeciesSuggestion } from "../uploads/responses.js";

const Percent = Nullable(Type.Number());
const CoverLayout = Type.Enum(["single", "quad"]);
const TripKind = Type.Enum(["trip", "event"], { description: "An event files under its own folder branch" });
const TripDateFields = {
  startDate: Nullable(Type.String({ format: "date" })),
  endDate: Nullable(Type.String({ format: "date", description: "None while the trip is still going" })),
  regionId: Nullable(Uuid()),
  activeOverride: Nullable(Type.Boolean({ description: "The user's choice over the dates; null goes by them" })),
};

// TripSummary in @lifer/shared trip.ts.
export const TripList = Open({
  trips: Type.Array(
    Open({
      id: Uuid(),
      name: Type.String(),
      sourceFolder: Type.String(),
      destinationFolder: Type.String(),
      speciesCount: Type.Integer(),
      captureCount: Type.Integer(),
      earliestTakenAt: Nullable(DateTime()),
      latestTakenAt: Nullable(DateTime()),
      coverPhotoUrl: Nullable(Type.String()),
      coverCropX: Percent,
      coverCropY: Percent,
      coverCropSize: Percent,
      coverLayout: CoverLayout,
      kind: TripKind,
      quadPhotoIds: Type.Array(Uuid(), { description: "Up to 4 recent photos, for a quad cover" }),
      processing: Type.Boolean({ description: "A scan or import is running" }),
      ...TripDateFields,
    }),
  ),
});

export const TripDetail = Open({
  id: Uuid(),
  name: Type.String(),
  description: Nullable(Type.String()),
  sourceFolder: Type.String(),
  destinationFolder: Type.String(),
  coverCaptureId: Nullable(Uuid()),
  coverCropX: Percent,
  coverCropY: Percent,
  coverCropSize: Percent,
  coverLayout: CoverLayout,
  kind: TripKind,
  speciesCovers: Type.Array(Type.Object({ speciesId: Uuid(), photoId: Uuid() }), {
    description: "The photo picked for a species' card on this trip, while it's still in the trip",
  }),
  ...TripDateFields,
});

export const TripSpecies = CollectionItems;

export const TripSummary = Open({
  speciesCount: Type.Integer(),
  liferCount: Type.Integer(),
  rareCount: Type.Integer(),
  endemicCount: Type.Integer(),
});

export const TripPhotos = Open({
  items: Type.Array(
    Open({
      photoId: Uuid(),
      width: Nullable(Type.Integer()),
      height: Nullable(Type.Integer()),
      captureId: Uuid(),
      domain: Type.Enum([...MODES], { description: "The photo's mode" }),
      speciesId: Nullable(Uuid()),
      scientificName: Nullable(Type.String()),
      commonName: Nullable(Type.String()),
      takenAt: Nullable(DateTime()),
      takenAtZoned: Nullable(Type.Boolean()),
      hasRaw: Type.Boolean(),
      originalRef: Nullable(Type.String()),
      inatObservationId: Nullable(Type.String()),
      originalKind: Nullable(Type.String()),
      originalManaged: Nullable(Type.Boolean()),
      tags: Type.Array(Type.String()),
      regionId: Nullable(Uuid()),
      locationLabel: Nullable(Type.String()),
      lat: Nullable(NumberLike()),
      lon: Nullable(NumberLike()),
      cameraModel: Nullable(Type.String()),
      lens: Nullable(Type.String()),
      focalLengthMm: Nullable(NumberLike()),
      aperture: Nullable(NumberLike()),
      shutter: Nullable(Type.String()),
      iso: Nullable(Type.Integer()),
      qualityRating: Nullable(Type.Integer()),
      taxonClass: Nullable(Type.String()),
      taxonOrder: Nullable(Type.String()),
      family: Nullable(Type.String()),
      sortOrder: Nullable(Type.Integer()),
      tier: Nullable(Type.String({ description: "The species' rarity tier (the user's own if set)" })),
    }),
  ),
});

const ScanSummaryFields = {
  relinked: Type.Integer(),
  markedStale: Type.Integer(),
  collisions: Type.Integer(),
  recovered: Type.Integer(),
  rawsLinked: Type.Integer(),
  newFiles: Type.Array(Open({ relativePath: Type.String(), cull: CullMarks })),
  cullRejected: Type.Integer(),
  cullPicked: Type.Integer(),
};

// The summary is mirrored top-level, alongside `result`, while the scan runs.
export const TripScanStatus = Open({
  ...jobStatusFields(Open(ScanSummaryFields)),
  tripId: Uuid(),
  ...ScanSummaryFields,
});

export const TripImportStatus = Open({
  ...jobStatusFields(
    Open({ imported: Type.Integer(), failed: Type.Integer(), skipped: Type.Integer(), hidden: Type.Integer() }),
  ),
  tripId: Uuid(),
  results: Type.Array(
    Open({
      relativePath: Type.String(),
      captureId: Type.Optional(Uuid()),
      error: Type.Optional(Type.String()),
      skipped: Type.Optional(Type.Literal("rejected")),
      hidden: Type.Optional(Type.Boolean()),
    }),
    { description: "Grows as files finish" },
  ),
});

export const TripInspection = Open({
  suggestions: Type.Array(SpeciesSuggestion),
  notWildlife: NotWildlife,
  invertebrate: Invertebrate,
  takenAt: Nullable(DateTime()),
});
