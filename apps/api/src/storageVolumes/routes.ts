// Storage volumes: external drives (desktop, registered here) and library roots (server, from
// LIFER_LIBRARY_ROOTS). Listing works everywhere; changing drives is desktop only. Connection
// state is computed on every GET, never stored.
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { pool, withTransaction } from "@lifer/core/db.js";
import { IdParams, Ok, notFoundOnInvalidId, replies, withSchemas } from "../lib/schema.js";
import { requireAuth } from "../auth/session.js";
import { desktopOnly } from "../settings/requireDesktopMode.js";
import { mountPathFor, getVolumeId, isSameVolumeAsDataDir } from "./volumeIdentity.js";
import { isReadableDir, mountedVolumes, registerDrive } from "./resolve.js";
import { DATA_DIR } from "@lifer/core/config.js";
import { freeSpace } from "@lifer/core/lib/freeSpace.js";
import { nudgeFilingQueue } from "../uploads/filingQueue.js";
import path from "node:path";
import { AddedStorageVolume, LibraryLocation, LibraryLocationList, StorageVolumeList } from "./responses.js";
import { connectShare, libraryLocations } from "./networkShares.js";
import { revealFile } from "../originals/browse.js";
import { appName } from "../lib/appBuild.js";

// A label must have something besides spaces, since it's trimmed before saving.
const Label = Type.String({ pattern: "\\S" });
const driveNotFound = notFoundOnInvalidId("Drive not found");
// Collection lists drives on every visit, and each probe shells out once per drive.
const LISTING_PROBE_MAX_AGE_MS = 30_000;
// Any write to storage_volumes invalidates Collection's cache, so last seen moves in coarse steps.
const LAST_SEEN_STEP_MS = 60 * 60 * 1000;

export async function storageVolumesRoutes(fastify: FastifyInstance): Promise<void> {
  const app = withSchemas(fastify);

  app.get(
    "/storage-volumes",
    { preValidation: requireAuth, schema: { response: replies(StorageVolumeList) } },
    async (request) => {
      const rows = await pool.query<{
        id: string;
        kind: "drive" | "root";
        label: string;
        platform_volume_id: string | null;
        root_path: string | null;
        last_known_mount_path: string;
        last_seen_at: string;
        is_default: boolean;
      }>(
        `SELECT id, kind, label, platform_volume_id, root_path, last_known_mount_path, last_seen_at, is_default
       FROM storage_volumes
       WHERE (user_id = $1 OR kind = 'root') AND removed_at IS NULL
       ORDER BY kind DESC, label`,
        [request.user!.id],
      );

      // Drive detection shells out, so only when there's a drive to check.
      const mounted = rows.rows.some((r) => r.kind === "drive") ? await mountedVolumes(LISTING_PROBE_MAX_AGE_MS) : [];
      const results = [];
      for (const row of rows.rows) {
        if (row.kind === "root") {
          results.push({
            id: row.id,
            label: row.label,
            kind: row.kind,
            mountPath: row.root_path!,
            rootPath: row.root_path,
            connected: isReadableDir(row.root_path!),
            freeBytes: await freeSpace(row.root_path!),
            lastSeenAt: row.last_seen_at,
            isDefault: false,
            managedByEnv: true,
          });
          continue;
        }
        const match = mounted.find((v) => v.platformVolumeId === row.platform_volume_id);
        const connected = match !== undefined;
        // Refresh the stored mount path while it's known to be connected, so a renamed mount is
        // corrected.
        if (connected && match!.mountPath !== row.last_known_mount_path) {
          await pool.query(
            `UPDATE storage_volumes SET last_known_mount_path = $1, last_seen_at = now() WHERE id = $2`,
            [match!.mountPath, row.id],
          );
        } else if (connected && Date.now() - new Date(row.last_seen_at).getTime() > LAST_SEEN_STEP_MS) {
          await pool.query(`UPDATE storage_volumes SET last_seen_at = now() WHERE id = $1`, [row.id]);
        }
        results.push({
          id: row.id,
          label: row.label,
          kind: row.kind,
          mountPath: connected ? match!.mountPath : row.last_known_mount_path,
          rootPath: null,
          connected,
          freeBytes: connected ? await freeSpace(match!.mountPath) : null,
          lastSeenAt: connected ? new Date().toISOString() : row.last_seen_at,
          isDefault: row.is_default,
          managedByEnv: false,
        });
      }
      // A drive just connected may have files waiting for it.
      if (results.some((v) => v.connected)) nudgeFilingQueue();
      return { volumes: results };
    },
  );

  // Shares and drives holding library files, each with whether it's reachable now.
  app.get(
    "/storage-volumes/library-locations",
    { preValidation: requireAuth, schema: { response: replies(LibraryLocationList) } },
    async (request) => ({ locations: await libraryLocations(request.user!.id) }),
  );

  // Mounts a remembered share through the OS. The request names a mount point only; the address
  // is whatever Lifer saw that mount point come from, never something the page sends.
  app.post(
    "/storage-volumes/library-locations/connect",
    {
      preValidation: [requireAuth, desktopOnly],
      schema: {
        body: Type.Object({ mountPath: Type.String({ minLength: 1 }) }, { additionalProperties: false }),
        response: replies(LibraryLocation),
      },
    },
    async (request, reply) => {
      const location = await connectShare(request.user!.id, request.body.mountPath);
      if (!location) return reply.code(404).send({ error: `${appName()} doesn't know which share that is` });
      return location;
    },
  );

  // Show in Finder for a library location, only one of this user's and only while it's reachable.
  app.post(
    "/storage-volumes/library-locations/reveal",
    {
      preValidation: [requireAuth, desktopOnly],
      schema: {
        body: Type.Object({ mountPath: Type.String({ minLength: 1 }) }, { additionalProperties: false }),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const location = (await libraryLocations(request.user!.id)).find((l) => l.mountPath === request.body.mountPath);
      if (!location) return reply.code(404).send({ error: `${appName()} doesn't know which share that is` });
      if (location.status !== "connected") return reply.code(409).send({ error: "That share isn't connected" });
      await revealFile(location.mountedAt ?? location.mountPath);
      return { ok: true };
    },
  );

  app.post(
    "/storage-volumes",
    {
      preValidation: [requireAuth, desktopOnly],
      schema: {
        // Absolute is checked in the handler, where path.isAbsolute knows this platform's rules.
        body: Type.Object({ path: Type.String({ minLength: 1 }), label: Label }, { additionalProperties: false }),
        response: replies(AddedStorageVolume, 201),
      },
    },
    async (request, reply) => {
      const { path: folderPath, label } = request.body;
      if (!path.isAbsolute(folderPath)) {
        return reply.code(400).send({ error: "path must be an absolute folder path" });
      }

      const mountPath = await mountPathFor(folderPath);
      const unidentified = () =>
        reply.code(400).send({
          error: ["darwin", "linux", "win32"].includes(process.platform)
            ? "Couldn't identify that drive. Is it a real external volume?"
            : "Multi-drive support isn't available on this operating system yet",
        });
      if (!(await getVolumeId(mountPath))) return unidentified();
      if (await isSameVolumeAsDataDir(mountPath, DATA_DIR)) {
        return reply.code(400).send({
          error: `That folder is on the same drive as your main ${appName()} storage, so there's no need to register it separately`,
        });
      }
      const added = await registerDrive(request.user!.id, folderPath, label.trim());
      if (!added) return unidentified();
      const { id: volumeId, readopted } = added;

      return reply
        .code(201)
        .send({ id: volumeId, label: label.trim(), mountPath: added.mountPath, connected: true, readopted });
    },
  );

  // A partial unique index allows one default, so clear the others first.
  app.put(
    "/storage-volumes/:id/default",
    // No body: the web app sends `{}`, which is ignored.
    {
      preValidation: [requireAuth, desktopOnly],
      config: driveNotFound,
      schema: { params: IdParams, response: replies(Ok) },
    },
    async (request, reply) => {
      const res = await withTransaction(async (client) => {
        await client.query(`UPDATE storage_volumes SET is_default = false WHERE user_id = $1`, [request.user!.id]);
        return client.query(`UPDATE storage_volumes SET is_default = true WHERE id = $1 AND user_id = $2`, [
          request.params.id,
          request.user!.id,
        ]);
      });
      if (res.rowCount === 0) return reply.code(404).send({ error: "Drive not found" });
      return { ok: true };
    },
  );

  app.put(
    "/storage-volumes/:id",
    {
      preValidation: [requireAuth, desktopOnly],
      config: driveNotFound,
      schema: {
        params: IdParams,
        body: Type.Object({ label: Label }, { additionalProperties: false }),
        response: replies(Ok),
      },
    },
    async (request, reply) => {
      const label = request.body.label.trim();
      const res = await pool.query(`UPDATE storage_volumes SET label = $1 WHERE id = $2 AND user_id = $3`, [
        label,
        request.params.id,
        request.user!.id,
      ]);
      if (res.rowCount === 0) return reply.code(404).send({ error: "Drive not found" });
      return { ok: true };
    },
  );

  // Unregistering touches no files: volume_id goes NULL and those originals resolve as plain paths.
  app.delete(
    "/storage-volumes/:id",
    {
      preValidation: [requireAuth, desktopOnly],
      config: driveNotFound,
      schema: { params: IdParams, response: replies(Ok) },
    },
    async (request) => {
      await pool.query(`DELETE FROM storage_volumes WHERE id = $1 AND user_id = $2`, [
        request.params.id,
        request.user!.id,
      ]);
      return { ok: true };
    },
  );
}
