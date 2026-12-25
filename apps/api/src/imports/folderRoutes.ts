// Folder imports for connected apps (imports.write, desktop only): the same scan a library
// reimport runs, so marks, species keywords and duplicates behave exactly as in Lifer's own import.
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { Type, type Static } from "typebox";
import { ORIGINALS_DIR, SINGLE_USER_MODE } from "@lifer/core/config.js";
import { isDirectory } from "@lifer/core/lib/allowedPaths.js";
import {
  LibraryFolderUnavailableError,
  checkLibraryFolder,
  knownLibraryProblem,
  libraryUnplugged,
} from "@lifer/core/lib/libraryFolder.js";
import { canonicalPath, isWithin } from "@lifer/core/lib/pathContainment.js";
import { pool } from "@lifer/core/db.js";
import { requireScope } from "../auth/session.js";
import { Nullable, replies, withSchemas } from "../lib/schema.js";
import {
  folderImportProgress,
  isCurrentAppImport,
  libraryMoving,
  relativeKey,
  scanRunning,
  startFolderImport,
  type AppImport,
} from "../library/routes.js";
import { tagWithRegisteredVolume } from "../storageVolumes/resolve.js";
import { chooseFolders, unchooseFolders, unreadableReply } from "../library/setAside.js";
import { identifyRoutes } from "./identifyRoutes.js";
import { tagsRoutes } from "./tagsRoutes.js";
import { filesImportRoutes } from "./filesRoutes.js";
import { versionsImportRoutes } from "./versionsRoutes.js";
import { SourceTags, sourceTagsProblem, tagSourceOf } from "../captures/tagSources.js";
import { userModes } from "../lib/modes.js";
import { appName } from "../lib/appBuild.js";
import { MODES } from "@lifer/shared";

const Started = Type.Object({
  id: Type.String(),
  mode: Type.Union([Type.Literal("in-place"), Type.Literal("copy")]),
});
const Progress = Type.Object({
  running: Type.Boolean(),
  processed: Type.Integer(),
  total: Type.Integer(),
  imported: Type.Optional(Type.Integer()),
  alreadyHad: Type.Optional(Type.Integer()),
  skipped: Type.Optional(Type.Integer()),
  needReview: Type.Optional(Type.Integer()),
  notWildlife: Type.Optional(Type.Integer({ description: "Photos left out because they show no wildlife" })),
  error: Type.Optional(Nullable(Type.String())),
  cancelled: Type.Optional(Type.Boolean()),
  inBoth: Type.Optional(
    Type.Array(Type.Object({ path: Type.String(), captureId: Type.String({ format: "uuid" }) }), {
      description:
        "Files sent by path that Lifer already holds a copy of elsewhere: left out, for the in-both relink. Comes once they've been checked",
    }),
  ),
  files: Type.Optional(
    Type.Array(
      Type.Object({
        path: Type.String({ description: "The file's path: the folder as sent, joined with its place inside it" }),
        captureId: Type.String({ format: "uuid" }),
        domainSkipped: Type.Optional(
          Type.Literal("mode_off", {
            description: "Its mode in `domains` is off for this account, so it was filed as if left out of `domains`",
          }),
        ),
      }),
      {
        description:
          "Once the import has ended: each file Lifer filed or already had, with its photo. Skipped and failed files are left out.",
      },
    ),
  ),
});

const MAX_TAGGED_FILES = 5000;
const MAX_LOOKUP_NAMES = 500;
const SpeciesLookupBody = Type.Object(
  {
    scientificNames: Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
      minItems: 1,
      maxItems: MAX_LOOKUP_NAMES,
    }),
  },
  { additionalProperties: false },
);
const SpeciesLookupReply = Type.Object({
  matches: Type.Array(
    Type.Object({
      name: Type.String({ description: "The name as sent" }),
      speciesId: Type.String({ format: "uuid" }),
      scientificName: Type.String({ description: "The species' current scientific name" }),
      match: Type.Union([Type.Literal("exact"), Type.Literal("synonym")]),
    }),
  ),
  unmatched: Type.Array(Type.String(), { description: "Names with no match" }),
});

/** Why an app may not import this folder: the home folder, a folder holding it, or a personal
 *  folder in it (Desktop, Documents, Downloads), which hold far more than photos. Null when fine. */
export function personalFolderRefusal(dir: string, home = os.homedir()): string | null {
  const real = canonicalPath(dir);
  const homeReal = canonicalPath(home);
  if (isWithin(real, homeReal))
    return `${appName()} doesn't import your whole home folder. Choose a folder with just the photos.`;
  const name = ["Desktop", "Documents", "Downloads"].find(
    (n) => path.join(homeReal, n).toLowerCase() === real.toLowerCase(),
  );
  return name ? `${appName()} doesn't import your whole ${name} folder. Choose a folder with just the photos.` : null;
}

// The import job is one shared scan, so only the latest run's id has progress to show.
let currentRun = 0;
// The app key that started the latest run; another app's key can't read its progress or files.
let currentKey: string | null = null;
// The latest run's folder as the app sent it, so `files` paths read back in the app's own terms.
let currentFolder = "";
// The latest run's final answer, kept once seen so a scan started after it never replaces it.
let ended: Static<typeof Progress> | null = null;
// The latest run's scan: once another scan has replaced it, its progress is no longer this run's.
let currentImport: AppImport | null = null;

/** Makes a started app import the one `/imports/v1/jobs/:id` reports; `folder` is what its files
 *  are relative to. Returns its id. */
export function trackAppImport(started: AppImport, keyId: string | null, folder: string): string {
  currentImport = started;
  currentRun++;
  currentKey = keyId;
  currentFolder = folder;
  ended = null;
  return String(currentRun);
}

export async function folderImportRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);
  await fastify.register(identifyRoutes);
  await fastify.register(tagsRoutes);
  await fastify.register(filesImportRoutes);
  await fastify.register(versionsImportRoutes);

  app.post(
    "/imports/v1/folders",
    {
      preValidation: requireScope("imports.write"),
      schema: {
        body: Type.Object(
          {
            path: Type.String({ minLength: 1, description: "Absolute folder path" }),
            mode: Type.Union([Type.Literal("in-place"), Type.Literal("copy")], {
              description:
                "in-place files stay where they are (only inside a library folder or drive); copy files a copy by species",
            }),
            domain: Type.Optional(
              Type.Union(
                MODES.filter((m) => m !== "wildlife").map((m) => Type.Literal(m)),
                {
                  description:
                    "File every photo in this mode (one that's on, not wildlife); left out, as Lifer decides",
                },
              ),
            ),
            domains: Type.Optional(
              Type.Record(
                Type.String({ minLength: 1, maxLength: 4096 }),
                Type.Union(MODES.map((m) => Type.Literal(m))),
                {
                  maxProperties: MAX_TAGGED_FILES,
                  description:
                    "The mode per file, by its path relative to the folder, over `domain`. A mode that's off files it as if left out, noted as `domainSkipped` in the job's `files`",
                },
              ),
            ),
            tags: Type.Optional(
              Type.Record(Type.String({ minLength: 1, maxLength: 4096 }), SourceTags, {
                maxProperties: MAX_TAGGED_FILES,
                description: "Facet tags per file, by its path relative to the folder, applied as each file is filed",
              }),
            ),
          },
          { additionalProperties: false },
        ),
        response: replies(Started, 202),
      },
    },
    async (request, reply) => {
      if (!SINGLE_USER_MODE)
        return reply.code(400).send({ error: `Folder imports are for the ${appName()} desktop app.` });
      const folder = request.body.path;
      if (!path.isAbsolute(folder)) return reply.code(400).send({ error: "path must be an absolute folder path" });
      const dir = path.resolve(folder);
      if (!(await isDirectory(dir))) return reply.code(400).send({ error: "That folder doesn't exist." });
      const refusal = personalFolderRefusal(dir);
      if (refusal) return reply.code(400).send({ error: refusal });

      const userId = request.user!.id;
      const { domain, domains, tags } = request.body;
      const modesOn = await userModes(userId);
      if (domain && !modesOn.includes(domain))
        return reply.code(400).send({ error: `Turn on ${domain} in ${appName()} first.`, code: "mode_off" });
      let tagging: { source: string; byPath: Map<string, Static<typeof SourceTags>> } | null = null;
      if (tags && Object.keys(tags).length > 0) {
        if (!request.apiKeyId) return reply.code(400).send({ error: "Tags are sent with a connected app's API key." });
        for (const list of Object.values(tags)) {
          const problem = sourceTagsProblem(list);
          if (problem) return reply.code(400).send({ error: problem });
        }
        const byPath = new Map(Object.entries(tags).map(([p, list]) => [relativeKey(p), list]));
        tagging = { source: await tagSourceOf(request.apiKeyId), byPath };
      }
      let perFile: AppImport["domains"];
      if (domains && Object.keys(domains).length > 0) {
        perFile = { byPath: new Map(), off: new Set() };
        for (const [p, m] of Object.entries(domains)) {
          if (!modesOn.includes(m)) perFile.off.add(relativeKey(p));
          else perFile.byPath.set(relativeKey(p), m === "wildlife" ? null : m);
        }
      }
      // In place only where Lifer already knows the location, so the files can be found again.
      const known =
        isWithin(path.resolve(ORIGINALS_DIR), dir) || (await tagWithRegisteredVolume(userId, dir)).volumeId !== null;
      const mode = request.body.mode === "in-place" && known ? "in-place" : "copy";
      if (libraryMoving()) return reply.code(409).send({ error: "Wait for the library move to finish." });
      // A copy is filed into the library as it's read: an unplugged drive's wait on this computer.
      const missing = knownLibraryProblem(await checkLibraryFolder());
      if (mode === "copy" && missing && !libraryUnplugged()) throw new LibraryFolderUnavailableError(missing.message);
      // Choosing a folder wins over an ignored one holding it.
      // Checked first, so an import that can't start changes nothing.
      if (scanRunning()) return reply.code(409).send({ error: "An import is already running." });
      const { chosen, unreadable } = await chooseFolders(userId, [dir]);
      if (unreadable) return reply.code(409).send(unreadableReply(unreadable));
      const started = startFolderImport(userId, dir, mode === "copy", request.apiKeyId ?? null, {
        domain: domain ?? null,
        domains: perFile,
        tagging,
      });
      if (!started) {
        // Another scan started meanwhile: the ignored folders go back as they were.
        await unchooseFolders(userId, chosen);
        return reply.code(409).send({ error: "An import is already running." });
      }
      return reply.code(202).send({ id: trackAppImport(started, request.apiKeyId ?? null, folder), mode });
    },
  );

  // Ids for uploads, without exposing the catalog: only the id and current name of an exact or
  // superseded-name hit come back, never common names, descriptions or anything else.
  app.post(
    "/imports/v1/species-lookup",
    {
      preValidation: requireScope("imports.write"),
      schema: { body: SpeciesLookupBody, response: replies(SpeciesLookupReply) },
    },
    async (request) => {
      const names = [...new Set(request.body.scientificNames.map((n) => n.trim()).filter(Boolean))];
      const res = await pool.query<{ key: string; id: string; scientific_name: string; kind: "exact" | "synonym" }>(
        `SELECT lower(s.scientific_name) AS key, s.id, s.scientific_name, 'exact' AS kind
           FROM species s WHERE lower(s.scientific_name) = ANY($1)
         UNION ALL
         SELECT lower(syn.synonym_name), s.id, s.scientific_name, 'synonym'
           FROM species_synonyms syn JOIN species s ON s.id = syn.species_id
          WHERE lower(syn.synonym_name) = ANY($1)`,
        [names.map((n) => n.toLowerCase())],
      );
      const matches: { name: string; speciesId: string; scientificName: string; match: "exact" | "synonym" }[] = [];
      const unmatched: string[] = [];
      for (const name of names) {
        const hits = res.rows.filter((r) => r.key === name.toLowerCase());
        // A current name wins over a superseded one.
        const exact = hits.filter((h) => h.kind === "exact");
        const candidates = exact.length > 0 ? exact : hits;
        const ids = new Set(candidates.map((h) => h.id));
        if (ids.size !== 1) unmatched.push(name);
        else
          matches.push({
            name,
            speciesId: candidates[0].id,
            scientificName: candidates[0].scientific_name,
            match: candidates[0].kind,
          });
      }
      return { matches, unmatched };
    },
  );

  app.get(
    "/imports/v1/jobs/:id",
    {
      preValidation: requireScope("imports.write"),
      schema: { params: Type.Object({ id: Type.String() }), response: replies(Progress) },
    },
    async (request, reply) => {
      const otherApp = request.apiKeyId !== undefined && request.apiKeyId !== currentKey;
      if (request.params.id !== String(currentRun) || otherApp)
        return reply.code(404).send({ error: "No such import." });
      if (ended) return ended;
      // Another scan started before this one's end was seen: its counts aren't this import's.
      if (!currentImport || !isCurrentAppImport(currentImport))
        return reply.code(404).send({ error: "No such import." });
      const { inBoth } = currentImport;
      const { filed, ...progress } = {
        filed: undefined,
        ...folderImportProgress(request.user!.id),
        ...(inBoth && { inBoth }),
      };
      if (!filed) return progress;
      const files = filed.map(({ relativePath, ...f }) => ({ path: path.join(currentFolder, relativePath), ...f }));
      ended = { ...progress, files };
      return ended;
    },
  );
}
