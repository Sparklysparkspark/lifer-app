// Response schemas for the settings routes. They document the answer in the OpenAPI document and
// type the web app's calls; fields not listed still pass through.
import { Type } from "typebox";
import { LoadProgress, Nullable, Open, Uuid, jobStatusFields } from "../lib/schema.js";
import { FILING_KINDS, MODES, VEHICLE_KINDS, VEHICLE_PRESETS } from "@lifer/shared";
import { SpeciesNameDisplay } from "./speciesNameDisplay.js";

/** Folder levels, outermost first (packages/shared/src/folderLayout.ts LayoutLevel). */
export const FolderLayout = Type.Array(Type.String({ minLength: 1, maxLength: 130 }), { minItems: 1, maxItems: 24 });

/** packages/shared/src/folderNaming.ts LevelNaming. */
const LevelNaming = Type.Object(
  {
    style: Type.Enum(["mine", "common", "scientific", "numbered", "natgeo"], {
      description: "mine: the pattern learned from the person's folders; the others are presets",
    }),
    pattern: Nullable(
      Type.Object(
        {
          name: Type.Enum(["common", "scientific"]),
          separator: Nullable(Type.Enum(["_", "-", ".", " "])),
          number: Type.Enum(["none", "taxonomic", "asFolders", "natgeo7"]),
          numberSeparator: Type.String({ maxLength: 3 }),
          numberWidth: Type.Integer({ minimum: 0, maximum: 6 }),
        },
        { additionalProperties: false },
      ),
    ),
    folders: Type.Record(Type.String({ maxLength: 200 }), Type.String({ minLength: 1, maxLength: 120 }), {
      description: "Existing folders by the catalog name they stand for, reused exactly",
    }),
  },
  { additionalProperties: false },
);

/** packages/shared/src/folderLayout.ts FilingRule. */
export const FilingRule = Type.Object(
  {
    layout: FolderLayout,
    branches: Type.Optional(
      Type.Array(
        Type.Object(
          { when: Type.Enum(["event", "trip", "other"]), levels: FolderLayout },
          { additionalProperties: false },
        ),
        { maxItems: 3, description: "Levels for a photo at an event, on a trip, or anything else; not in Wildlife" },
      ),
    ),
    topFolder: Nullable(Type.String({ maxLength: 120 })),
    subfolder: Type.Boolean({ description: "Ends in Lifer's RAW, Adjusted, Video or Audio folder" }),
    volumeIds: Type.Array(Uuid(), {
      maxItems: 20,
      description: "The drives or library roots, in the order they fill; empty for this computer or the library",
    }),
    multiDrive: Type.Enum(["fill", "mirror"], {
      description: "With two or more drives: fill one then the next, or copy each file to every drive",
    }),
    keepFreeGb: Type.Number({ minimum: 0, maximum: 100000, description: "Fill mode moves on below this free space" }),
    folder: Nullable(
      Type.String({
        maxLength: 2000,
        description: "Where the tree starts: relative to the drive, or absolute; null for the default",
      }),
    ),
    naming: Type.Optional(
      Type.Object(
        {
          group: Type.Optional(LevelNaming),
          order: Type.Optional(LevelNaming),
          family: Type.Optional(LevelNaming),
          genus: Type.Optional(LevelNaming),
          species: Type.Optional(LevelNaming),
        },
        { additionalProperties: false, description: "How taxon folders are named, per level" },
      ),
    ),
  },
  { additionalProperties: false },
);

/** The edits rule plus any kind with its own; a kind left out is filed like edits. */
export const FilingRules = Type.Object(
  {
    edit: FilingRule,
    raw: Type.Optional(FilingRule),
    cameraJpeg: Type.Optional(FilingRule),
    video: Type.Optional(FilingRule),
    audio: Type.Optional(FilingRule),
  },
  { additionalProperties: false },
);

/** Filing rules per mode other than Wildlife, for the modes that are on. */
export const ModeFilingRules = Type.Object(
  Object.fromEntries(MODES.filter((m) => m !== "wildlife").map((m) => [m, Type.Optional(FilingRules)])),
  { additionalProperties: false },
);

export const DetectedFiling = Type.Object({
  kinds: Type.Array(
    Open({
      kind: Type.Enum(["raw", "edit", "video"]),
      files: Type.Integer(),
      verdict: Type.Enum(["organized", "partly", "unorganized"]),
      levels: Type.Array(Type.String()),
      topFolder: Nullable(Type.String()),
      subfolder: Nullable(Type.String()),
      coverage: Type.Number(),
      since: Nullable(Type.Integer()),
      examples: Type.Array(Type.String(), { description: "Absolute paths of files that follow it" }),
      root: Type.String({ description: "The picked folder it was read from" }),
      driveLabel: Nullable(Type.String()),
      rule: FilingRule,
    }),
  ),
  scanned: Type.Integer(),
  complete: Type.Boolean({ description: "False when the file cap or time budget cut the read short" }),
});

export const VehicleKind = Type.Enum([...VEHICLE_KINDS]);
// Each preset picks the default grouping on the Vehicles page; everything stays changeable.
export const VehiclePreset = Type.Enum([...VEHICLE_PRESETS]);

// SettingsResponse in @lifer/shared settings.ts.
export const Settings = Open({
  filingRules: FilingRules,
  hideObscureSpecies: Type.Boolean(),
  speciesSuggestEnabled: Type.Boolean(),
  anyTaxaSearchEnabled: Type.Boolean(),
  fetchWithheldPhotos: Type.Boolean({ description: "Per install, shared by every account on it" }),
  technicalDiving: Type.Boolean(),
  speciesNamingStyles: Type.Array(Type.String()),
  // The View menu's species name choice, or null when never set.
  speciesNameDisplay: Nullable(SpeciesNameDisplay),
  tipsEnabled: Type.Boolean(),
  tipsSeen: Type.Array(Type.String(), { description: "Ids of the in-app tips this account has seen" }),
  locale: Nullable(Type.String({ description: "The interface language, or null for automatic" })),
  abaCodesAvailable: Type.Boolean(),
  dataDir: Type.String({ description: "The photo library folder" }),
  deploymentMode: Type.Enum(["desktop", "server"]),
  catalogLoading: Nullable(
    Type.Enum(["running", "failed"], { description: "While a fresh server loads its species catalog" }),
  ),
  catalogProgress: Type.Optional(Nullable(LoadProgress)),
  libraryRoots: Type.Array(Open({ label: Type.String(), path: Type.String() }), {
    description: "Admin-declared extra library folders; always empty on desktop",
  }),
  modes: Type.Array(Type.Enum([...MODES]), { description: "The modes this account has on" }),
  modesChosen: Type.Boolean({ description: "Whether the person has ever picked their modes" }),
  modeFilingRules: Type.Optional(ModeFilingRules),
  vehicleKinds: Type.Optional(Type.Array(VehicleKind, { description: "Only with Vehicles on" })),
  vehiclePreset: Type.Optional(VehiclePreset),
});

/** A background job's status whose `result` isn't described. */
export const AnyJobStatus = Open(jobStatusFields(Type.Unknown()));

export const StorageLocation = Open({ dataDir: Type.String(), changeable: Type.Boolean() });

export const MapStatus = Open({
  ...jobStatusFields(Type.Unknown()),
  available: Type.Boolean(),
  downloaded: Type.Boolean(),
  reliefDownloaded: Type.Boolean(),
  detail: Type.Array(Type.String(), { description: "Countries with a detailed map downloaded" }),
  sizeBytes: Nullable(Type.Number()),
  downloading: Type.Boolean(),
});

export const EmbeddingModelStatus = Open({
  ...jobStatusFields(Type.Unknown()),
  activeModel: Nullable(Type.Enum(["identification", "general"])),
  downloaded: Type.Boolean(),
  idModelDownloaded: Type.Boolean(),
  sceneModelDownloaded: Type.Boolean(),
  usable: Type.Boolean(),
  sizeBytes: Nullable(Type.Number()),
});

/** The move's outcome, or `started` with ?background=1 (then poll the status route). */
export const ReorganizeOutcome = Open({
  started: Type.Optional(Type.Boolean()),
  moved: Type.Optional(Type.Integer()),
  skipped: Type.Optional(Type.Integer()),
  failed: Type.Optional(Type.Integer()),
  total: Type.Optional(Type.Integer()),
  waiting: Type.Optional(Type.Integer({ description: "Queued for a drive that isn't connected" })),
  lastError: Type.Optional(Nullable(Type.String())),
});

export const ReorganizePreview = Type.Object({
  moves: Type.Array(
    Type.Object({
      kind: Type.Enum([...FILING_KINDS]),
      to: Nullable(Type.String({ description: "The drive or folder; null for the library" })),
      count: Type.Integer(),
      waiting: Type.Boolean({ description: "That drive isn't connected, so the files wait for it" }),
    }),
  ),
});

export const ReorganizePreviewStatus = Type.Object(jobStatusFields(ReorganizePreview));

/** The move's outcome, or `started` with ?background=1 (then poll the status route). */
export const StorageMoveOutcome = Open({
  started: Type.Optional(Type.Boolean()),
  dataDir: Type.Optional(Type.String()),
  previousDataDir: Type.Optional(Type.String()),
  filesMoved: Type.Optional(Type.Boolean()),
  restartRequired: Type.Optional(Type.Boolean()),
});
