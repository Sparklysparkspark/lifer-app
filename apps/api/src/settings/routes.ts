import { mkdir, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { Type, type TSchema } from "typebox";
import { pool } from "@lifer/core/db.js";
import { requireAuth } from "../auth/session.js";
import { DATA_DIR, SINGLE_USER_MODE, LIBRARY_ROOTS } from "@lifer/core/config.js";
import { allowedRootFor, allowedRoots, assertAllowedPath } from "@lifer/core/lib/allowedPaths.js";
import { LIBRARY_UPLOAD_DIR_NAME } from "../lib/uploadWorkDir.js";
import {
  REORGANIZE_IDLE_COUNTS,
  reorganizePreview,
  runReorganize,
  type ReorganizePreviewMove,
  type ReorganizeCounts,
  type ReorganizeResult,
} from "../uploads/reorganizeOriginals.js";
import {
  checkCatalogUpdate,
  startCatalogUpdateJob,
  catalogUpdate,
  catalogFirstBootState,
  catalogLoadProgress,
} from "../species/catalogSeedUpdate.js";
import { isWithheldPhotoFetchEnabled, setWithheldPhotoFetchEnabled } from "../species/withheldPhotos.js";
import { createJob, runningJobsProgress, type Job } from "../lib/job.js";
import { desktopOnly } from "./requireDesktopMode.js";
import { Flag, Nullable, replies, withSchemas } from "../lib/schema.js";
import { assetRoutes } from "./assets.js";
import { deleteLocalLibraryRoutes } from "./deleteLocalLibrary.js";
import { storageMoveRoutes } from "./storageMove.js";
import { layoutMatchRoutes } from "../library/layoutMatchRoutes.js";
import {
  AnyJobStatus,
  DetectedFiling,
  FilingRules,
  ReorganizeOutcome,
  ReorganizePreviewStatus,
  Settings,
  VehicleKind as VehicleKindSchema,
  VehiclePreset as VehiclePresetSchema,
} from "./responses.js";
import {
  FILING_KINDS,
  MODES,
  isLayoutLevel,
  type FilingKind,
  type FilingRules as Rules,
  type Mode,
  type VehicleKind,
  type VehiclePreset,
} from "@lifer/shared";
import { getUserFileSettings, levelAllowed, parseFilingRule } from "../lib/userFileSettings.js";
import { userModes } from "../lib/modes.js";
import { folderLayoutExample } from "../uploads/managedFolders.js";
import { detectFiling } from "../uploads/filingDetect.js";
import { SpeciesNameDisplay, getSpeciesNameDisplay, setSpeciesNameDisplay } from "./speciesNameDisplay.js";

export { recoverInterruptedStorageMigration } from "./storageMove.js";

// After a mode's rules change, Reorganize can be limited to that mode's files.
const ReorganizeMode = Type.Optional(
  Type.Enum([...MODES], { description: "Only this mode's files; every file if left out" }),
);

/** Why a filing rule can't be saved, or null. A drive must be one of the user's (or a library
 *  root); a folder on it is relative, and one without a drive is absolute and, on a server, inside
 *  the allowed roots. */
async function invalidRule(
  userId: string,
  rule: {
    layout: string[];
    branches?: { levels: string[] }[];
    topFolder: string | null;
    volumeIds: string[];
    folder: string | null;
  },
  mode: Mode,
): Promise<string | null> {
  const levels = [...rule.layout, ...(rule.branches ?? []).flatMap((b) => b.levels)];
  if (!levels.every((l) => levelAllowed(l, mode))) return "Unknown folder level";
  if (mode === "wildlife" && rule.branches?.length) return "Branches are for other modes";
  if (rule.topFolder?.trim() && !isLayoutLevel(`fixed:${rule.topFolder.trim()}`)) return "Bad top folder";
  if (rule.volumeIds.length > 0) {
    const known = await pool.query(
      `SELECT 1 FROM storage_volumes WHERE id = ANY($1::uuid[]) AND (user_id = $2 OR kind = 'root') AND removed_at IS NULL`,
      [rule.volumeIds, userId],
    );
    if (known.rows.length !== new Set(rule.volumeIds).size) return "Unknown drive";
    if (rule.folder && (path.isAbsolute(rule.folder) || rule.folder.split(/[\\/]/).includes(".."))) return "Bad folder";
  } else if (rule.folder) {
    if (!path.isAbsolute(rule.folder)) return "Bad folder";
    assertAllowedPath(rule.folder);
  }
  return null;
}

// Lifer's own subfolders, hidden when picking a library folder (uploads: lib/uploadWorkDir.ts).
const LIFER_INTERNAL_DIR_NAMES = new Set([
  "Lifer Photos",
  "display",
  "thumb",
  "reference-display",
  "reference-thumb",
  "maps",
  "tmp",
  "uploads",
  LIBRARY_UPLOAD_DIR_NAME,
]);

// Every on/off setting is a PUT of `{ enabled }` answered with the saved value under its own name.
const EnabledBody = Type.Object({ enabled: Type.Boolean() }, { additionalProperties: false });
const toggleSchema = (name: string) => ({
  body: EnabledBody,
  response: replies(Type.Object({ [name]: Type.Boolean() }) as TSchema),
});

const Started = Type.Object({ started: Type.Boolean() });
const Cancelled = Type.Object({ cancelled: Type.Boolean() });

// ABA alpha codes only exist for North and Central American birds, so the naming option is only
// offered once a downloaded pack actually has aba-coded species.
async function abaCodesAvailable(): Promise<boolean> {
  const res = await pool.query(
    `SELECT EXISTS (
       SELECT 1 FROM pack_species ps JOIN species s ON s.id = ps.species_id WHERE s.aba_code IS NOT NULL
     ) AS available`,
  );
  return res.rows[0]?.available ?? false;
}

// The folder layout only changes where future uploads land; moving existing files is the explicit
// POST /settings/reorganize-originals. Only managed originals are ever moved.
export async function settingsRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  // The desktop app's taskbar and dock progress; a server answers 404 so the poll stops.
  app.get(
    "/settings/jobs/progress",
    {
      preValidation: [requireAuth, desktopOnly],
      schema: {
        response: replies(Type.Object({ running: Type.Integer(), progress: Nullable(Type.Number()) })),
      },
    },
    async () => runningJobsProgress(),
  );

  app.get("/settings", { preValidation: requireAuth, schema: { response: replies(Settings) } }, async (request) => {
    const res = await pool.query<{
      hide_obscure_species: boolean;
      species_suggest_enabled: boolean;
      any_taxa_search_enabled: boolean;
      technical_diving: boolean;
      species_naming_styles: string[];
      tips_enabled: boolean;
      tips_seen: string[];
      locale: string | null;
      modes_chosen: boolean;
      vehicle_kinds: VehicleKind[];
      vehicle_preset: VehiclePreset;
    }>(
      `SELECT hide_obscure_species, species_suggest_enabled, any_taxa_search_enabled, technical_diving, species_naming_styles, tips_enabled, tips_seen, locale, modes_changed_at IS NOT NULL AS modes_chosen,
              vehicle_kinds, vehicle_preset FROM users WHERE id = $1`,
      [request.user!.id],
    );
    const others = (await userModes(request.user!.id)).filter((m) => m !== "wildlife");
    const vehicles = others.includes("vehicles") && res.rows[0];
    return {
      filingRules: (await getUserFileSettings(request.user!.id)).rules,
      hideObscureSpecies: res.rows[0]?.hide_obscure_species ?? true,
      speciesSuggestEnabled: res.rows[0]?.species_suggest_enabled ?? true,
      anyTaxaSearchEnabled: res.rows[0]?.any_taxa_search_enabled ?? true,
      // Per install, not per account: the photos are shared by everyone on it.
      fetchWithheldPhotos: await isWithheldPhotoFetchEnabled(),
      technicalDiving: res.rows[0]?.technical_diving ?? false,
      speciesNamingStyles: res.rows[0]?.species_naming_styles ?? [],
      speciesNameDisplay: await getSpeciesNameDisplay(request.user!.id),
      tipsEnabled: res.rows[0]?.tips_enabled ?? true,
      tipsSeen: res.rows[0]?.tips_seen ?? [],
      // The interface language, or null for automatic (the browser's or system's language).
      locale: res.rows[0]?.locale ?? null,
      abaCodesAvailable: await abaCodesAvailable(),
      // Where the photo library lives (not APP_DATA_DIR, which is app-internal downloads), and
      // which kind of install this is, so the web app never has to infer the mode from a 404.
      dataDir: DATA_DIR,
      deploymentMode: SINGLE_USER_MODE ? ("desktop" as const) : ("server" as const),
      // "running" while a fresh server is still loading its species/region catalog.
      catalogLoading: catalogFirstBootState(),
      catalogProgress: catalogLoadProgress(),
      libraryRoots: SINGLE_USER_MODE ? [] : LIBRARY_ROOTS,
      modes: await userModes(request.user!.id),
      // False until the person picks their modes (Beaver's first run, Settings > Modes).
      modesChosen: res.rows[0]?.modes_chosen ?? false,
      // Only with a mode other than Wildlife on, so a Wildlife account's answer is as before.
      ...(others.length > 0 && {
        modeFilingRules: Object.fromEntries(
          await Promise.all(others.map(async (m) => [m, (await getUserFileSettings(request.user!.id, m)).rules])),
        ),
      }),
      ...(vehicles && { vehicleKinds: vehicles.vehicle_kinds, vehiclePreset: vehicles.vehicle_preset }),
    };
  });

  // Vehicles: the kinds shown and the preset behind the default grouping.
  const VehicleChoices = Type.Object({
    vehicleKinds: Type.Array(VehicleKindSchema, { minItems: 1, uniqueItems: true }),
    vehiclePreset: VehiclePresetSchema,
  });
  app.put(
    "/settings/vehicles",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(VehicleChoices.properties, { additionalProperties: false }),
        response: replies(VehicleChoices),
      },
    },
    async (request, reply) => {
      if (!(await userModes(request.user!.id)).includes("vehicles"))
        return reply.code(404).send({ error: "Not found" });
      const { vehicleKinds, vehiclePreset } = request.body;
      await pool.query(`UPDATE users SET vehicle_kinds = $1, vehicle_preset = $2 WHERE id = $3`, [
        vehicleKinds,
        vehiclePreset,
        request.user!.id,
      ]);
      return { vehicleKinds, vehiclePreset };
    },
  );

  // Where each kind of file is filed, for Wildlife or the given mode. Only new imports follow it;
  // existing files move only via the explicit "Reorganize".
  app.put(
    "/settings/filing-rules",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          {
            ...FilingRules.properties,
            mode: Type.Optional(
              Type.Enum([...MODES], { description: "The mode the rules are for; Wildlife if left out" }),
            ),
          },
          { additionalProperties: false },
        ),
        response: replies(Type.Object({ filingRules: FilingRules })),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const mode = request.body.mode ?? "wildlife";
      if (mode !== "wildlife" && !(await userModes(userId)).includes(mode))
        return reply.code(400).send({ error: "That mode is off" });
      const rules: Partial<Rules> = {};
      for (const kind of FILING_KINDS) {
        const given = request.body[kind];
        if (!given) continue;
        const bad = await invalidRule(userId, given, mode);
        if (bad) return reply.code(400).send({ error: bad });
        rules[kind] = parseFilingRule(given, mode)!;
      }
      if (mode === "wildlife")
        await pool.query(`UPDATE users SET filing_rules = $1 WHERE id = $2`, [JSON.stringify(rules), userId]);
      else
        await pool.query(
          `UPDATE users SET mode_filing_rules = jsonb_set(mode_filing_rules, ARRAY[$3], $1::jsonb) WHERE id = $2`,
          [JSON.stringify(rules), userId, mode],
        );
      return { filingRules: rules as Rules };
    },
  );

  // Where a rule would file one of the user's recent files of that kind (one with a place, trip and
  // date when there is one, so most levels show), or a sample before there are any.
  app.get(
    "/settings/folder-layout/example",
    {
      preValidation: requireAuth,
      schema: {
        querystring: Type.Object({
          layout: Type.String({ maxLength: 2000, description: "Levels, comma-separated, outermost first" }),
          kind: Type.Optional(Type.Enum([...FILING_KINDS])),
          topFolder: Type.Optional(Type.String({ maxLength: 120 })),
          subfolder: Type.Optional(Type.Enum(["true", "false"])),
          mode: Type.Optional(Type.Enum([...MODES])),
          branches: Type.Optional(
            Type.String({ maxLength: 8000, description: "JSON of the rule's branches, outside Wildlife" }),
          ),
        }),
        response: replies(
          Type.Object({
            path: Type.String(),
            sample: Type.Boolean(),
            branches: Type.Optional(
              Type.Array(Type.Object({ when: Type.Enum(["event", "trip", "other"]), path: Type.String() }), {
                description: "One example per branch, outside Wildlife",
              }),
            ),
          }),
        ),
      },
    },
    async (request, reply) => {
      const { query } = request;
      const mode = query.mode ?? "wildlife";
      const layout = query.layout.split(",").filter(Boolean);
      let branches: { when: "event" | "trip" | "other"; levels: string[] }[] | undefined;
      try {
        branches = query.branches ? JSON.parse(query.branches) : undefined;
      } catch {
        return reply.code(400).send({ error: "Bad branches" });
      }
      const whens = ["event", "trip", "other"];
      if (
        branches &&
        (mode === "wildlife" ||
          !Array.isArray(branches) ||
          !branches.every((b) => whens.includes(b?.when) && Array.isArray(b.levels) && b.levels.length > 0))
      )
        return reply.code(400).send({ error: "Bad branches" });
      const levels = [...layout, ...(branches ?? []).flatMap((b) => b.levels)];
      if (layout.length === 0 || !levels.every((l) => typeof l === "string" && levelAllowed(l, mode)))
        return reply.code(400).send({ error: "Unknown folder level" });
      const topFolder = query.topFolder?.trim() || null;
      if (topFolder && !isLayoutLevel(`fixed:${topFolder}`)) return reply.code(400).send({ error: "Bad top folder" });
      return folderLayoutExample(
        request.user!.id,
        { layout, branches, topFolder, subfolder: query.subfolder !== "false" },
        (query.kind ?? "edit") as FilingKind,
        mode,
      );
    },
  );

  // How the picked folders are already filed, per kind of file, with the rule that keeps filing
  // new files the same way. Reads names only, within a time budget, so it answers in seconds.
  app.post(
    "/settings/filing-rules/detect",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          { folders: Type.Array(Type.String({ minLength: 1, maxLength: 4096 }), { minItems: 1, maxItems: 20 }) },
          { additionalProperties: false },
        ),
        response: replies(DetectedFiling),
      },
    },
    async (request, reply) => {
      const folders: string[] = [];
      for (const folder of request.body.folders) {
        if (!path.isAbsolute(folder)) return reply.code(400).send({ error: "Pick a folder" });
        const allowed = assertAllowedPath(folder);
        if (
          !(await stat(allowed).then(
            (s) => s.isDirectory(),
            () => false,
          ))
        )
          return reply.code(400).send({ error: "That folder isn't there any more" });
        folders.push(allowed);
      }
      return detectFiling(request.user!.id, [...new Set(folders)]);
    },
  );

  // An account preference, so it's decided once rather than per region.
  app.put(
    "/settings/hide-obscure-species",
    { preValidation: requireAuth, schema: toggleSchema("hideObscureSpecies") },
    async (request) => {
      const { enabled } = request.body;
      await pool.query(`UPDATE users SET hide_obscure_species = $1 WHERE id = $2`, [enabled, request.user!.id]);
      return { hideObscureSpecies: enabled };
    },
  );

  // Changes which depth counts as obscure (recreational ~60m vs technical 120m), separately
  // from whether obscure species are hidden at all.
  app.put(
    "/settings/technical-diving",
    { preValidation: requireAuth, schema: toggleSchema("technicalDiving") },
    async (request) => {
      const { enabled } = request.body;
      await pool.query(`UPDATE users SET technical_diving = $1 WHERE id = $2`, [enabled, request.user!.id]);
      return { technicalDiving: enabled };
    },
  );

  app.put("/settings/tips", { preValidation: requireAuth, schema: toggleSchema("tipsEnabled") }, async (request) => {
    const { enabled } = request.body;
    await pool.query(`UPDATE users SET tips_enabled = $1 WHERE id = $2`, [enabled, request.user!.id]);
    return { tipsEnabled: enabled };
  });

  // A tip id the web app defines (lib/tips.ts); unknown ids are kept, harmlessly, since the list
  // grows with the app.
  const TipId = Type.String({ pattern: "^[a-z0-9-]{1,64}$" });
  app.post(
    "/settings/tips/seen",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object({ id: TipId }, { additionalProperties: false }),
        response: replies(Type.Object({ tipsSeen: Type.Array(Type.String()) })),
      },
    },
    async (request) => {
      const res = await pool.query<{ tips_seen: string[] }>(
        `UPDATE users SET tips_seen = CASE WHEN $1 = ANY(tips_seen) THEN tips_seen ELSE array_append(tips_seen, $1) END
          WHERE id = $2 RETURNING tips_seen`,
        [request.body.id, request.user!.id],
      );
      return { tipsSeen: res.rows[0]?.tips_seen ?? [] };
    },
  );

  // "Show tips again": every tip shows once more, and tips are back on.
  app.post(
    "/settings/tips/reset",
    {
      preValidation: requireAuth,
      schema: { response: replies(Type.Object({ tipsSeen: Type.Array(Type.String()), tipsEnabled: Type.Boolean() })) },
    },
    async (request) => {
      await pool.query(`UPDATE users SET tips_seen = '{}', tips_enabled = true WHERE id = $1`, [request.user!.id]);
      return { tipsSeen: [], tipsEnabled: true };
    },
  );

  // Folder naming and EXIF species tags app-wide (see composeSpeciesName). Array order is display
  // order: the first part that resolves is the primary name, the rest go in parens. aba_code is
  // refused when no pack has any, since it would never do anything.
  const SpeciesNamingStyle = Type.Enum(["common", "latin", "aba_code", "ebird_code", "tree"]);
  app.put(
    "/settings/species-naming-style",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object({ styles: Type.Array(SpeciesNamingStyle) }, { additionalProperties: false }),
        response: replies(Type.Object({ speciesNamingStyles: Type.Array(SpeciesNamingStyle) })),
      },
    },
    async (request, reply) => {
      const { styles } = request.body;
      if (styles.includes("aba_code") && !(await abaCodesAvailable())) {
        return reply.code(400).send({ error: "No downloaded region has any ABA-coded species yet" });
      }
      // De-dupe keeping each style's first position, since order is display order.
      const deduped = styles.filter((s, i) => styles.indexOf(s) === i);
      await pool.query(`UPDATE users SET species_naming_styles = $1 WHERE id = $2`, [deduped, request.user!.id]);
      return { speciesNamingStyles: deduped };
    },
  );

  // How cards and share pages show species names (the View menu's Main name + Also show).
  app.put(
    "/settings/species-name-display",
    {
      preValidation: requireAuth,
      schema: { body: SpeciesNameDisplay, response: replies(Type.Object({ speciesNameDisplay: SpeciesNameDisplay })) },
    },
    async (request) => {
      return { speciesNameDisplay: await setSpeciesNameDisplay(request.user!.id, request.body) };
    },
  );

  // The interface language: a BCP 47 tag like "de" or "zh-Hans", or null for automatic. The web app
  // falls back to English for a language it has no translation of, so any well-formed tag is kept.
  const LocaleTag = Type.String({ pattern: "^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$", maxLength: 35 });
  app.put(
    "/settings/locale",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object({ locale: Nullable(LocaleTag) }, { additionalProperties: false }),
        response: replies(Type.Object({ locale: Nullable(Type.String()) })),
      },
    },
    async (request) => {
      const { locale } = request.body;
      await pool.query(`UPDATE users SET locale = $1 WHERE id = $2`, [locale, request.user!.id]);
      return { locale };
    },
  );

  // On by default since matching runs on-device; users can still turn the suggestion cards off.
  app.put(
    "/settings/species-suggest",
    { preValidation: requireAuth, schema: toggleSchema("speciesSuggestEnabled") },
    async (request) => {
      const { enabled } = request.body;
      await pool.query(`UPDATE users SET species_suggest_enabled = $1 WHERE id = $2`, [enabled, request.user!.id]);
      return { speciesSuggestEnabled: enabled };
    },
  );

  // Off by default: a live third-party lookup (/species/inat-search, /species/other-taxa).
  app.put(
    "/settings/any-taxa-search",
    { preValidation: requireAuth, schema: toggleSchema("anyTaxaSearchEnabled") },
    async (request) => {
      const { enabled } = request.body;
      await pool.query(`UPDATE users SET any_taxa_search_enabled = $1 WHERE id = $2`, [enabled, request.user!.id]);
      return { anyTaxaSearchEnabled: enabled };
    },
  );

  // On by default: downloads, for personal viewing, the iNaturalist photos packs can't include
  // for licensing reasons (species/withheldPhotos.ts). Turning it off stops a running fetch.
  app.put(
    "/settings/fetch-withheld-photos",
    { preValidation: requireAuth, schema: toggleSchema("fetchWithheldPhotos") },
    async (request) => {
      const { enabled } = request.body;
      await setWithheldPhotoFetchEnabled(enabled);
      return { fetchWithheldPhotos: enabled };
    },
  );

  // Check first, apply on demand, like pack updates: the fresh-install seed never reaches a
  // running install.
  app.get("/settings/catalog-update", { preValidation: requireAuth, schema: {} }, async () => {
    return checkCatalogUpdate(pool);
  });

  // Background job + poll (see lib/job.ts): download, then one-transaction apply, then the
  // gallery vectors when the model is installed.
  app.post(
    "/settings/catalog-update/apply",
    { preValidation: requireAuth, schema: { response: replies(Started) } },
    async (_request, reply) => {
      if (!startCatalogUpdateJob(pool)) return reply.code(409).send({ error: "A catalog update is already running" });
      return { started: true };
    },
  );

  app.get(
    "/settings/catalog-update/status",
    { preValidation: requireAuth, schema: { response: replies(AnyJobStatus) } },
    async () => catalogUpdate.status,
  );

  app.post(
    "/settings/catalog-update/cancel",
    { preValidation: requireAuth, schema: { response: replies(Cancelled) } },
    async () => ({ cancelled: catalogUpdate.cancel() }),
  );

  // A background job, so a dropped connection doesn't stop it halfway. POST still waits for the
  // result by default; ?background=1 returns at once for polling.
  // The move engine is uploads/reorganizeOriginals.ts.
  const reorganizeJob = createJob<ReorganizeResult, ReorganizeCounts>("reorganize-originals", REORGANIZE_IDLE_COUNTS);

  app.post(
    "/settings/reorganize-originals",
    {
      preValidation: requireAuth,
      schema: {
        querystring: Type.Object({
          background: Flag("1 to start the job and return at once, for polling"),
          mode: ReorganizeMode,
        }),
        response: replies(ReorganizeOutcome),
      },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { mode } = request.query;
      const run = (ctx: Parameters<typeof runReorganize>[0]) =>
        runReorganize(ctx, userId, reorganizeJob.status, undefined, mode);
      if (!reorganizeJob.start(run, { phase: "preparing" })) {
        return reply.code(409).send({ error: "Photos are already being reorganized" });
      }
      if (request.query.background === "1") return { started: true };
      await reorganizeJob.settled();
      const status = reorganizeJob.status;
      if (status.error) return reply.code(500).send({ error: status.error, code: "reorganize_failed" });
      if (status.result) return status.result;
      const { moved, skipped, failed } = status;
      return { moved, skipped, failed, total: status.total ?? moved + skipped + failed };
    },
  );

  // What Reorganize would move, per kind and destination, for its confirmation. A dry run takes as
  // long as a run, so it's a job per user with progress and Cancel; its result holds the moves.
  const previewJobs = new Map<string, Job<{ moves: ReorganizePreviewMove[] }>>();
  const previewJob = (userId: string) => {
    let job = previewJobs.get(userId);
    if (!job) previewJobs.set(userId, (job = createJob(`reorganize-preview-${userId}`)));
    return job;
  };

  app.post(
    "/settings/reorganize-originals/preview",
    {
      preValidation: requireAuth,
      schema: { querystring: Type.Object({ mode: ReorganizeMode }), response: replies(Started) },
    },
    async (request, reply) => {
      const userId = request.user!.id;
      const { mode } = request.query;
      const started = previewJob(userId).start(async (ctx) => ({ moves: await reorganizePreview(userId, mode, ctx) }), {
        phase: "checking",
      });
      if (!started) return reply.code(409).send({ error: "Already checking what Reorganize would move" });
      return { started: true };
    },
  );

  app.get(
    "/settings/reorganize-originals/preview/status",
    { preValidation: requireAuth, schema: { response: replies(ReorganizePreviewStatus) } },
    async (request) => previewJob(request.user!.id).status,
  );

  app.post(
    "/settings/reorganize-originals/preview/cancel",
    { preValidation: requireAuth, schema: { response: replies(Cancelled) } },
    async (request) => ({ cancelled: previewJob(request.user!.id).cancel() }),
  );

  app.get(
    "/settings/reorganize-originals/status",
    { preValidation: requireAuth, schema: { response: replies(AnyJobStatus) } },
    async () => reorganizeJob.status,
  );

  app.post(
    "/settings/reorganize-originals/cancel",
    { preValidation: requireAuth, schema: { response: replies(Cancelled) } },
    async () => ({ cancelled: reorganizeJob.cancel() }),
  );

  app.get(
    "/settings/browse-directory",
    {
      preValidation: requireAuth,
      // The absolute-path and allowed-root checks stay in the handler (lib/allowedPaths.ts).
      schema: { querystring: Type.Object({ path: Type.Optional(Type.String()) }) },
    },
    async (request, reply) => {
      // On a server the browser is confined to the allowed roots: with no path it lists them,
      // and it can't climb above one (see lib/allowedPaths.ts).
      if (!SINGLE_USER_MODE && !request.query.path) {
        return {
          path: null,
          parent: null,
          entries: allowedRoots().map((r) => ({ name: r.label, path: r.path })),
        };
      }
      const requested = request.query.path || os.homedir();
      if (!path.isAbsolute(requested)) return reply.code(400).send({ error: "path must be absolute" });
      const target = assertAllowedPath(requested);
      let entries: string[];
      try {
        entries = (await readdir(target, { withFileTypes: true }))
          .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !LIFER_INTERNAL_DIR_NAMES.has(e.name))
          .map((e) => e.name)
          .sort((a, b) => a.localeCompare(b));
      } catch (err) {
        request.log.warn({ err, path: target }, "Couldn't read a folder for the folder picker");
        return reply.code(400).send({ error: "Can't read that folder" });
      }
      const parent = path.dirname(target);
      const parentAllowed = parent !== target && (SINGLE_USER_MODE || allowedRootFor(parent) != null);
      return {
        path: target,
        parent: parentAllowed ? parent : null,
        entries: entries.map((name) => ({ name, path: path.join(target, name) })),
      };
    },
  );

  // The folder picker's "New folder": one folder, by name, inside one the picker may show.
  // A folder already there by that name is simply used.
  app.post(
    "/settings/browse-directory/new-folder",
    {
      preValidation: requireAuth,
      schema: {
        body: Type.Object(
          { parent: Type.String({ minLength: 1 }), name: Type.String({ minLength: 1, maxLength: 255 }) },
          { additionalProperties: false },
        ),
        response: replies(Type.Object({ path: Type.String() })),
      },
    },
    async (request, reply) => {
      const name = request.body.name.trim();
      if (!name || name === "." || name === ".." || /[/\\\0]/.test(name))
        return reply.code(400).send({ error: "That name can't be used for a folder" });
      if (!path.isAbsolute(request.body.parent)) return reply.code(400).send({ error: "parent must be absolute" });
      const folder = path.join(assertAllowedPath(request.body.parent), name);
      try {
        await mkdir(folder);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        const existing = code === "EEXIST" ? await stat(folder).catch(() => null) : null;
        if (!existing?.isDirectory())
          return reply.code(400).send({
            error:
              code === "EACCES" || code === "EPERM" || code === "EROFS"
                ? "Lifer can't make a folder there"
                : code === "EEXIST"
                  ? "A file already has that name"
                  : "Couldn't make that folder",
          });
      }
      // Checked again once it exists: a symlink by that name must not lead outside.
      return { path: assertAllowedPath(folder) };
    },
  );

  await app.register(storageMoveRoutes);
  await app.register(deleteLocalLibraryRoutes);
  await app.register(assetRoutes);
  await app.register(layoutMatchRoutes);
}
