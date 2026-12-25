// The few Immich API calls Lifer makes. Reads, plus the species tags, uploads, albums and archiving Publish
// asks for: Lifer never deletes, moves or edits anything else in Immich.
import { SINGLE_USER_MODE } from "@lifer/core/config.js";
import { createWriteStream, openAsBlob } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { assertAllowedTarget, guardedDispatcher, viaDispatcher } from "../../lib/outboundGuard.js";

// Tag upsert and tag-asset routes, and the /api/server/version path, are all present from here.
export const MIN_IMMICH_VERSION = [1, 118, 0] as const;
// Asset `visibility` replaced `isArchived` in 1.133.0; uploads stopped needing (and taking) deviceAssetId and
// deviceId in 3.0.0; the bulk asset update moved from PUT to PATCH in 4.0.0.
const VISIBILITY_VERSION = [1, 133, 0] as const;
const NO_DEVICE_IDS_VERSION = [3, 0, 0] as const;
const PATCH_ASSETS_VERSION = [4, 0, 0] as const;
const UPLOAD_CHECK_BATCH = 1000;

type Version = { major: number; minor: number; patch: number };

export interface ImmichAsset {
  id: string;
  type: string;
  checksum: string;
  originalFileName: string;
  updatedAt: string;
  isTrashed?: boolean;
  exifInfo?: { fileSizeInByte?: number | null } | null;
}

export interface ImmichUploadCheck {
  id: string;
  action: "accept" | "reject";
  assetId?: string;
  reason?: string;
  /** Set on a duplicate that sits in Immich's trash. */
  isTrashed?: boolean;
}

export interface ImmichAlbum {
  id: string;
  albumName: string;
  assetCount: number;
}

/** A failure to show the user, already in plain words. */
export class ImmichError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = "ImmichError";
  }
}

export function versionText(v: { major: number; minor: number; patch: number }): string {
  return `${v.major}.${v.minor}.${v.patch}`;
}

function atLeast(v: Version, [a, b, c]: readonly [number, number, number]): boolean {
  return v.major !== a ? v.major > a : v.minor !== b ? v.minor > b : v.patch >= c;
}

export function isSupportedVersion(v: Version): boolean {
  return atLeast(v, MIN_IMMICH_VERSION);
}

/** "https://photos.example.com/" or with "/api" typed on the end: the server's root, no slash. */
export function normalizeServerUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  url.hash = "";
  url.search = "";
  return url
    .toString()
    .replace(/\/+$/, "")
    .replace(/\/api$/, "");
}

// Server addresses are typed by the user, so cloud metadata addresses are refused, and loopback too except on
// the desktop, where an Immich on the same computer is the user's own.
const dispatcher = guardedDispatcher({ allowLoopback: SINGLE_USER_MODE });

export class ImmichClient {
  constructor(
    readonly baseUrl: string,
    private readonly apiKey: string,
  ) {}

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(`${this.baseUrl}/api${path}`);
    let res: Response;
    try {
      await assertAllowedTarget(url, undefined, SINGLE_USER_MODE);
      res = await fetch(url, {
        ...init,
        ...viaDispatcher(dispatcher),
        headers: { "x-api-key": this.apiKey, accept: "application/json", ...init.headers },
      });
    } catch (err) {
      if ((err as Error).name === "AbortError") throw err;
      throw new ImmichError("Couldn't reach the Immich server. Check the address and that it's running.");
    }
    if (res.status === 401) throw new ImmichError("Immich didn't accept the API key.", 401);
    if (res.status === 403)
      throw new ImmichError("The API key isn't allowed to do this. Give it album, asset and tag permissions.", 403);
    if (!res.ok) throw new ImmichError("Immich couldn't answer. Try again later.", res.status);
    return res;
  }

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    return (await (await this.request(path, init)).json()) as T;
  }

  private serverVersion?: Promise<Version>;

  version(): Promise<Version> {
    return this.json("/server/version");
  }

  /** The server's version, asked once per client, for the calls whose shape changed between versions. */
  private cachedVersion(): Promise<Version> {
    this.serverVersion ??= this.version().catch((err) => {
      this.serverVersion = undefined;
      throw err;
    });
    return this.serverVersion;
  }

  /** Proves the key works (the version route answers without one). */
  me(): Promise<{ id: string; email: string }> {
    return this.json("/users/me");
  }

  albums(): Promise<ImmichAlbum[]> {
    return this.json("/albums");
  }

  /** Every asset in the album. Immich 3 no longer lists them on the album, so they're searched for. */
  async albumAssets(albumId: string, signal?: AbortSignal): Promise<ImmichAsset[]> {
    const album = await this.json<{ assets?: ImmichAsset[] }>(`/albums/${encodeURIComponent(albumId)}`, { signal });
    if (album.assets) return album.assets;
    const all: ImmichAsset[] = [];
    for (let page: number | null = 1; page !== null;) {
      const res: { assets: { items: ImmichAsset[]; nextPage: string | null } } = await this.json("/search/metadata", {
        method: "POST",
        signal,
        headers: JSON_BODY,
        body: JSON.stringify({ albumIds: [albumId], page, size: 1000, withExif: true }),
      });
      all.push(...res.assets.items);
      page = Number(res.assets.nextPage) || null;
    }
    return all;
  }

  async downloadOriginal(assetId: string, dest: string, signal?: AbortSignal): Promise<void> {
    const res = await this.request(`/assets/${encodeURIComponent(assetId)}/original`, {
      signal,
      headers: { accept: "application/octet-stream" },
    });
    if (!res.body) throw new ImmichError("Immich sent an empty file.");
    await pipeline(Readable.fromWeb(res.body as WebReadableStream), createWriteStream(dest), { signal });
  }

  /** A small preview of the asset, for the list of photos waiting for a species. */
  async thumbnail(assetId: string): Promise<{ type: string; body: Buffer }> {
    const res = await this.request(`/assets/${encodeURIComponent(assetId)}/thumbnail?size=thumbnail`, {
      headers: { accept: "image/*" },
    });
    return { type: res.headers.get("content-type") ?? "image/webp", body: Buffer.from(await res.arrayBuffer()) };
  }

  /** Which files Immich already has, by SHA-1 (hex or base64). `action` is "accept" or "reject". */
  async checkUploads(items: { id: string; sha1: string }[]): Promise<ImmichUploadCheck[]> {
    const results: ImmichUploadCheck[] = [];
    for (let i = 0; i < items.length; i += UPLOAD_CHECK_BATCH) {
      const assets = items.slice(i, i + UPLOAD_CHECK_BATCH).map(({ id, sha1 }) => ({ id, checksum: sha1 }));
      const res = await this.json<{ results: ImmichUploadCheck[] }>("/assets/bulk-upload-check", {
        method: "POST",
        body: JSON.stringify({ assets }),
        headers: JSON_BODY,
      });
      results.push(...res.results);
    }
    return results;
  }

  /** Uploads the file at `path`, streamed from disk, with its XMP `sidecar` when there is one (every supported
   *  version takes `sidecarData`). Immich answers "duplicate" when it has the bytes already. */
  async upload(
    path: string,
    meta: { fileCreatedAt: string; fileModifiedAt: string; filename: string; sidecar?: string },
  ): Promise<{ id: string; status: "created" | "duplicate" }> {
    const [file, version] = await Promise.all([openAsBlob(path), this.cachedVersion()]);
    const form = new FormData();
    if (!atLeast(version, NO_DEVICE_IDS_VERSION)) {
      form.append("deviceAssetId", `${meta.filename}-${file.size}`);
      form.append("deviceId", "lifer");
    }
    form.append("fileCreatedAt", meta.fileCreatedAt);
    form.append("fileModifiedAt", meta.fileModifiedAt);
    form.append("assetData", file, meta.filename);
    if (meta.sidecar) form.append("sidecarData", await openAsBlob(meta.sidecar), `${meta.filename}.xmp`);
    return this.json("/assets", { method: "POST", body: form });
  }

  createAlbum(name: string, assetIds: string[]): Promise<ImmichAlbum> {
    return this.json("/albums", {
      method: "POST",
      body: JSON.stringify({ albumName: name, assetIds }),
      headers: JSON_BODY,
    });
  }

  /** Answers per asset; one already in the album comes back `success: false, error: "duplicate"`. */
  addToAlbum(albumId: string, assetIds: string[]): Promise<{ id: string; success: boolean; error?: string }[]> {
    return this.json(`/albums/${encodeURIComponent(albumId)}/assets`, {
      method: "PUT",
      body: JSON.stringify({ ids: assetIds }),
      headers: JSON_BODY,
    });
  }

  /** Brings trashed assets back from Immich's trash. */
  async restoreFromTrash(assetIds: string[]): Promise<void> {
    await this.request("/trash/restore/assets", {
      method: "POST",
      body: JSON.stringify({ ids: assetIds }),
      headers: JSON_BODY,
    });
  }

  /** Moves the assets to Immich's archive (hidden from the timeline, never deleted). */
  async archive(assetIds: string[]): Promise<void> {
    const version = await this.cachedVersion();
    const change = atLeast(version, VISIBILITY_VERSION) ? { visibility: "archive" } : { isArchived: true };
    await this.request("/assets", {
      method: atLeast(version, PATCH_ASSETS_VERSION) ? "PATCH" : "PUT",
      body: JSON.stringify({ ids: assetIds, ...change }),
      headers: JSON_BODY,
    });
  }

  tags(): Promise<{ id: string; value: string }[]> {
    return this.json("/tags");
  }

  /** Creates the tags that don't exist yet; answers every one with its id. */
  upsertTags(values: string[]): Promise<{ id: string; value: string }[]> {
    return this.json("/tags", { method: "PUT", body: JSON.stringify({ tags: values }), headers: JSON_BODY });
  }

  async tagAssets(tagId: string, assetIds: string[]): Promise<void> {
    await this.request(`/tags/${encodeURIComponent(tagId)}/assets`, {
      method: "PUT",
      body: JSON.stringify({ ids: assetIds }),
      headers: JSON_BODY,
    });
  }

  async untagAssets(tagId: string, assetIds: string[]): Promise<void> {
    await this.request(`/tags/${encodeURIComponent(tagId)}/assets`, {
      method: "DELETE",
      body: JSON.stringify({ ids: assetIds }),
      headers: JSON_BODY,
    });
  }
}

const JSON_BODY = { "content-type": "application/json" };
