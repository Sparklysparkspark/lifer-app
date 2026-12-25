# MOD-5 implementation plan: Publish

Status: plan, 2026-12-24. No code changed. Breaks down MOD-5 from [One archive app with modes](./modular-photo-apps.md)
("Getting finished edits out: Publish", "Phases", "Risks", decisions 9 and 10), on top of
[MOD-1](./mod-1-implementation.md), [MOD-2](./mod-2-implementation.md) and [MOD-3](./mod-3-implementation.md).
Task prefix `MOD5-`.

**Goal.** Finished edits leave the archive on their own and stay up to date. A **destination** is a place they go:
a folder first, then Immich (from the desktop and from the server), then Apple Photos on a Mac. Each destination
has a **rule** (which modes, albums, minimum rating) and a **ledger** row per moment it holds, so a run sends only
what's new or changed, never a duplicate, and is safe to run again. Runs are background jobs; an offline
destination waits and catches up.

**What MOD-5 doesn't do.** Google Photos directly (see the terms check below), RAW files, videos, rendering a JPEG
from a RAW, sharing, two-way sync, or anything that reads a destination's own photos back in (Immich's inbound
sync stays exactly as it is). Album export (`apps/api/src/albums/export.ts`) and Send keywords to Apple Photos
(`apps/api/src/integrations/applePhotos/send.ts`) stay as they are: they are one-off actions, Publish is the
standing rule.

**How we know Lifer is unchanged.** Every existing test passes unedited. A Lifer build with a Wildlife account
sees no Publish group, the Immich routes still answer 404 `server_only` on the desktop
(`apps/api/src/integrations/immich/routes.desktop.test.ts` passes as is), no scheduler starts, and the screenshot
pass of Settings matches before.

## Open decisions (each built as recommended, cheap to change)

1. **Lifer gets Publish?** Recommend Beaver only for now (and a server account that already has a non-Wildlife
   mode, the same rule as Settings > Modes). One function, `publishAvailable()`, decides; flipping it later is one
   line. Keeps "Lifer stays exactly as it is".
2. **RAW-only moments.** Recommend skip them and count them ("38 have no edit yet"). Rendering a JPEG from a RAW is
   a different feature. Built as a filter in `publish/select.ts`.
3. **Replaced edits.** Recommend: by default the newer edit is added and the old one is left alone. A per-destination
   switch, off by default, archives the old one in Immich or removes the old file in a folder, only for items the
   ledger says Lifer sent and whose bytes are unchanged (main plan decision 10). Apple Photos can't remove anything
   by script, so there the old one gets a "Replaced" keyword instead.
4. **Default folder layout for a folder destination.** Recommend "Same as my library" (each moment's mode filing
   rule, from `filingFolderForCapture`), with "One folder" as the other choice. Album-named folders are not offered:
   a photo in three albums would be three files.
5. **Destinations per instance, not synced.** Recommend a destination lives on the desktop or server where it was
   set up, with its own ledger. Syncing ledgers between two writers into one Immich invites races; the Immich
   checksum check already stops an identical file arriving twice. Settings > Publish on each side says where it
   runs. Built as plain per-instance tables with no sync hooks.
6. **Google Photos directly.** Recommend not in MOD-5 (terms check below). The folder destination plus Google
   Drive for desktop's "upload to Google Photos" covers it; the folder panel says so in one line.
7. **Immich on the same computer as the desktop app.** `outboundGuard.ts` refuses loopback addresses, so an Immich
   at `http://localhost:2283` can't be linked from the desktop today. Recommend allowing loopback on the desktop
   only (one user, nothing to protect from them); the server keeps refusing it. One argument to
   `guardedDispatcher`.

## Google Photos API terms check (2026-12-24, public docs)

From [Library API updates](https://developers.google.com/photos/support/updates) and the
[Photos API user data and developer policy](https://developers.google.com/photos/support/api-policy):

- Since 31 March 2025 the `photoslibrary`, `photoslibrary.readonly` and `photoslibrary.sharing` scopes are gone.
  What's left: `photoslibrary.appendonly` (upload with `mediaItems.batchCreate`, `albums.create`),
  `photoslibrary.readonly.appcreateddata` and `photoslibrary.edit.appcreateddata`.
- Uploading and creating albums still work. An app can read, add to, patch and remove from **only the albums and
  items it created**. Shared-album calls answer 403. Choosing from the rest of a library goes through the Picker API.
- The policy asks for an in-app disclosure before consent, a privacy policy, and for restricted scopes a security
  assessment (CASA, possibly a third-party letter). Higher quotas need the Photos Partner Program. "Do not make a
  substitute for Google Photos."
- Not in the docs but follows from OAuth: every self-hosted server would need its own redirect address registered
  with one shared Google client, and an open-source app ships that client's id in public. Verification is per
  client, so one verified client would have to serve every install.

**Verdict.** Technically possible (upload plus app-created albums is exactly what Publish needs, and re-running
works through the app-created read scope), but the verification, assessment and quota costs fall on the owner for
a free AGPL app, and self-hosted redirects don't fit. Not built in MOD-5. Revisit only if users ask after the
folder route ships.

## Settled choices this plan builds in

- **What a "finished edit" is.** Per moment (a capture with its linked versions), the shown file: the same choice
  album export makes (`export.ts`, `main = jpeg ?? non-raw ?? first` over `filesCaptureOf`), minus RAWs. Only
  `ref_type = 'path'` originals: a photo Lifer brought in from Immich by reference is never published, so nothing
  ever echoes back into the Immich it came from.
- **What's written into the sent copy.** Exactly what Lifer writes into its own files today:
  `captureWriteData(userId, captureId)` (`apps/api/src/uploads/xmpSidecarSync.ts:100`) written into the copy with
  `writeCaptureMetadata` (embedded, never with `originalId`, so the library's write records don't move). Capture
  time with zone, GPS, caption, keywords and credits come from the user's existing templates. Sensitive species'
  copies go through `sensitiveCapturesAmong` and `stripPreciseLocation` as album export does; the per-destination
  "Hide sensitive locations" switch is on by default for Publish (album export's default stays off). Lifer has no
  "private place" today, so only sensitive species are stripped.
- **The library is never touched.** The copy is made in `uploadTempDir()` (server) or the app's temp folder
  (desktop), written there, sent, then deleted. A folder destination inside the library is refused, as album export
  refuses it.
- **The ledger.** One row per destination and moment: the original sent, the source file's existing SHA-256
  (`computeContentHash`), the SHA-1 of the bytes sent (Immich dedupes on SHA-1:
  `AssetBulkUploadCheckItem.checksum`, "Base64 or hex encoded SHA1 hash"), a metadata hash (stable JSON of the
  `XmpSidecarData` written), the remote reference (folder-relative path, Immich asset id, or Photos media item id),
  the albums it was put in, and `checked_at`. A moment is due when it has no row, its shown original or source hash
  changed, its metadata hash changed, or its album set changed. Candidates are narrowed in SQL first by
  `captures_all.updated_at > checked_at` (sync push already relies on that column moving on every edit,
  `107_captures_updated_at.sql`, `150_sync_push.sql`) plus album membership, so an hourly tick over 300,000 photos
  reads only what moved.
- **Lost ledger or the file's already there.** Before sending, a folder compares by path and SHA-1; Immich asks
  `POST /assets/bulk-upload-check` in batches of 1,000 and takes `reject`/`duplicate` with its `assetId` into the
  ledger; Apple Photos looks up by original file name and capture time with today's `LOOKUP_SCRIPT` and `pickMatch`.
  This only works if rendering the same moment twice gives identical bytes; MOD5-03 proves it or strips whatever
  timestamp breaks it.
- **When it runs.** A per-user, per-destination job (`createJob`, so the existing activity indicator shows it), on a
  15-minute tick started from `startupJobs.ts` beside `startImmichSync`, plus **Publish now** and a nudge when a
  destination or its rule changes. A tick that finds nothing due does nothing. An unreachable destination (NAS
  asleep, Immich down, Photos not allowed) ends the run with `waiting` and its reason; the next tick tries again.
  Nothing queues on disk: the ledger diff is the queue.
- **First send is a dry run.** A new destination, or one whose rule changed to include more photos, shows counts
  ("2,140 to send, 12 already there, 38 have no edit yet, 4 sensitive, location removed") and sends nothing until
  the user presses **Publish**. Later runs go on their own.
- **Never deletes by default.** See open decision 3. Removing a moment from a rule (an album taken off, a mode
  switched off) leaves it in the destination and drops it from the ledger's "should be there" set; nothing is pulled.
- **Immich writes are said plainly.** The link form says once, in one line, that {appName} will add photos and
  albums to this Immich, and the API key needs `asset.upload`, `album.create`, `albumAsset.create`, `album.read`,
  `asset.read`, plus `asset.update` only when "archive replaced" is on.
- **Session only.** Publish routes are signed-in-session routes like album export (they write files and send photos
  out), never API-key routes, so `integrations/openapi.ts` and the API guide don't change.

## Standing rules for every task

As MOD-3: organised themed commits on main, no branches or PRs, no AI attribution; `git add -p` for
`apps/web/src/locales/en.json`, `apps/api/src/apiRoutes.ts` and `apps/api/src/startupJobs.ts`; migrations and
integration tests against `lifer_test`; any API server outside vitest runs with `HOME` set to a scratch folder;
API tasks in one wave don't commit generated API types, the wave's stabilise pass runs `npm run gen:api-types`;
invented names and paths only (`/Volumes/Archive A`, "Family Trips"); no em dashes anywhere; `{appName}` in copy.
Never point a test or a dev run at the owner's real library or app data, and never at a real Immich: Immich tests
use recorded fixtures (`apps/api/src/integrations/immich/__fixtures__`) or a throwaway Docker Immich. UI tasks read
`docs/plans/ux-rules.md`, use house components, and finish with the screenshot HIG self-review (light and dark,
390, 1280 and 2560 px; extreme seed: 300,000 photos, 5,000 albums, 200-character album and folder names, 40
destinations), for a Lifer build (must match before) and a Beaver build.

## Migration numbers

| Number | File                           | Task    |
| ------ | ------------------------------ | ------- |
| 255    | `255_publish_destinations.sql` | MOD5-01 |
| 256    | `256_publish_ledger.sql`       | MOD5-01 |

257 to 259 stay free for MOD-5 follow-ups. Never reuse 248 or lower.

---

## Waves

| Wave | Tasks                              | Workers          | Why this order                                                    |
| ---- | ---------------------------------- | ---------------- | ----------------------------------------------------------------- |
| 1    | MOD5-01, MOD5-02                   | 2 Opus           | Schema and shared types; the Immich client's new calls            |
| 2    | MOD5-03 then MOD5-04 (one worker)  | 1 Opus           | The engine and its routes, with adapter stubs the next wave fills |
| 3    | MOD5-05, MOD5-06, MOD5-07, MOD5-08 | 3 Opus, 1 Sonnet | Folder, Immich and Apple Photos adapters, and Settings > Publish  |
| 4    | MOD5-09, MOD5-10                   | 1 Sonnet, 1 Opus | Docs; verification over the whole of MOD-5                        |

10 tasks. Release note: the folder destination (MOD5-05) can ship with Beaver's first public release on its own;
Immich and Apple Photos follow when their tasks are green.

---

## Wave 1

### MOD5-01 Schema and shared types (migrations 255, 256)

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Depends on:** nothing.
- **Files:** `packages/data-pipeline/migrations/255_publish_destinations.sql`, `256_publish_ledger.sql` (new),
  `packages/data-pipeline/src/migration255.integration.test.ts` (new); `packages/shared/src/publish.ts` (new),
  `packages/shared/src/index.ts`; `apps/api/src/lib/appBuild.ts` (`publishAvailable`), its test.
- **What changes:**
  - 255 `publish_destinations`: `id uuid`, `user_id` (cascade), `kind text CHECK (kind IN ('folder','immich',
'applePhotos'))`, `name text`, `config jsonb` (folder: `path`, `layout: 'library'|'flat'`; Immich: `albums: bool`),
    `rule jsonb` (`modes`, `albumIds`, `minRating`), `hide_sensitive bool DEFAULT true`, `retire_replaced bool
DEFAULT false`, `paused bool DEFAULT false`, `confirmed_at timestamptz` (null until the first dry run is accepted),
    `last_run_at`, `last_state text` (`idle|sent|waiting|failed`), `last_reason text`, `last_counts jsonb`,
    `created_at`. Immich destinations use the user's existing `immich_links` row (one link per user); no second
    copy of the key.
  - 256 `publish_ledger`: `destination_id` (cascade), `capture_id` (the moment's group capture, cascade),
    `original_id`, `source_sha256 text`, `sent_sha1 text`, `metadata_hash text`, `remote_ref text`,
    `albums text[] DEFAULT '{}'`, `sent_at`, `checked_at`, PK `(destination_id, capture_id)`, index on
    `(destination_id, checked_at)`.
  - Shared `publish.ts`: `DESTINATION_KINDS`, `type PublishRule`, `DEFAULT_PUBLISH_RULE` (every mode that's on, no
    albums filter, no rating), and the count keys the API and web share (`toSend`, `alreadyThere`, `noEdit`,
    `sensitive`, `waiting`, `sent`, `failed`).
  - `publishAvailable(userModes)`: true in the Beaver build, or on a server when the account has a non-Wildlife
    mode (reuse the predicate MOD3 uses for Settings > Modes). False for Lifer with Wildlife only (decision 1).
- **Test:** migrate a seeded `lifer_test` from 254 (or from main's latest if MOD-4 hasn't landed): `captures` hash
  unchanged, both tables empty, deleting a user or capture cascades. `publishAvailable` is false for a Lifer build
  with `{wildlife}`, true for Beaver.

### MOD5-02 Immich client: upload, duplicate check, albums, archive

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Depends on:** nothing.
- **Files:** `apps/api/src/integrations/immich/client.ts`, `client.test.ts`, `__fixtures__/` (new recorded
  responses), `apps/api/src/lib/outboundGuard.ts` (an `allowLoopback` option, decision 7) and its test.
- **What changes:** new methods, all through the existing `request` so errors stay in plain words:
  - `checkUploads(items: {id, sha1}[])`: `POST /assets/bulk-upload-check`, 1,000 per call; answers
    `{id, action, assetId?, reason?}`.
  - `upload(file, {fileCreatedAt, fileModifiedAt, filename})`: `POST /assets` multipart; answers `{id, status:
'created'|'duplicate'}`. Immich's main spec (4.0.0-rc) requires only `assetData`, `fileCreatedAt`,
    `fileModifiedAt`; older servers also required `deviceAssetId` and `deviceId`. Send those two only below the
    version that dropped them (check Immich's release notes and record the number beside `MIN_IMMICH_VERSION`).
    Streams the file, never buffers it.
  - `createAlbum(name, assetIds)`, `addToAlbum(albumId, assetIds)` (`PUT /albums/{id}/assets`); `albums()` already
    exists for reuse-by-name.
  - `archive(assetIds)`: bulk update with `visibility: 'archive'` (older servers: `isArchived: true`), sent as
    `PATCH /assets` from Immich 4 and `PUT` below it (PUT is dropped in v5).
  - The comment at the top changes from "Reads only" to say what's written now, in one line.
  - `guardedDispatcher({ allowLoopback })`; the Immich client passes `SINGLE_USER_MODE` for it.
- **Test:** fixtures for each call, both upload shapes by version, a 403 on upload gives the "API key isn't allowed"
  message, a 2,500-item check makes three calls. Loopback refused on the server, allowed on the desktop, link-local
  and metadata addresses refused on both.

---

## Wave 2

### MOD5-03 The publish engine

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** L.
- **Depends on:** MOD5-01.
- **Files:** `apps/api/src/publish/select.ts`, `render.ts`, `run.ts`, `destination.ts` (new);
  `apps/api/src/publish/folder.ts`, `immich.ts`, `applePhotos.ts` (new, stubs that throw "not built yet", filled in
  wave 3); `apps/api/src/startupJobs.ts` (`startPublishing()` beside `startImmichSync()`, only when any account
  `publishAvailable`); tests.
- **What changes:**
  - `destination.ts`: the adapter shape each kind fills: `reachable()`, `existing(items)` (what's already there by
    SHA-1 or lookup), `send(file, meta)` (returns `remoteRef`), `addToAlbums(refs, names)`, `retire(ref)` (only
    called when `retire_replaced` is on).
  - `select.ts`: the due moments for one destination, in SQL: `captures_all` filtered by `domain = ANY(rule.modes)`
    intersected with `userModes`, album and rating filters, `NOT deleted`, joined to the shown file
    (`filesCaptureOf`, non-RAW, `ref_type = 'path'`, as `export.ts` picks it), left-joined to the ledger, narrowed by
    `updated_at > checked_at` and album set. Pages of 500 by capture id, so memory is flat at any library size.
    RAW-only moments are counted as `noEdit` (decision 2).
  - `render.ts`: copy the shown file to a temp folder, write `captureWriteData` into it with `writeCaptureMetadata`,
    strip sensitive locations when the destination says so, hash it (SHA-1) and hash the metadata. Proves two
    renders of one moment give identical bytes; if exiftool stamps a time that breaks it, pin or drop that tag in
    the copy only.
  - `run.ts`: `publishJob(userId, destinationId)` per user and destination (the `syncJob` pattern in
    `immich/sync.ts:110`). A run: `reachable()` or end as `waiting`; ask `existing()` for the due batch; render and
    `send` the rest one at a time (`ctx.throwIfCancelled()` between files, so nothing is half sent); write the ledger
    row in the same step as the send succeeds; replaced edits call `retire` only when allowed and the old item is
    unchanged. A source on a drive that isn't connected counts as `waiting` and stays due. Disk-full and permission
    errors go through `friendlyFsErrorMessage`. `preview(destinationId)` runs `select` and `existing` only and
    returns counts. The tick: every 15 minutes, each confirmed, unpaused destination whose `select` finds anything.
- **Test (integration, `lifer_test`, a fake adapter):** a run sends each due moment once; a second run sends
  nothing; changing a species or a tag resends only that moment; showing another version sends the new file and
  calls `retire` only with the switch on; a RAW-only moment and an Immich-referenced photo are never sent; a
  sensitive species' copy has no GPS; an unreachable adapter ends `waiting` and the next run catches up; cancelling
  mid-run leaves no ledger row without a send; 300,000 seeded moments with 10 changed select only 10 and finish
  the select in under a second.

### MOD5-04 Publish routes

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Depends on:** MOD5-03 (same worker).
- **Files:** `apps/api/src/publish/routes.ts` (new), `apps/api/src/apiRoutes.ts` (register), tests.
- **What changes:** every route `requireAuth`, and 404 with `code: 'publish_unavailable'` when `publishAvailable` is
  false (the Lifer build answers 404 to all of it, as Immich does on the desktop today).
  - `GET /publish/destinations` (each with its state, reason and counts), `POST` (validated per kind: a folder must be
    absolute, pass `assertAllowedPath`, exist, be writable and sit outside `ORIGINALS_DIR`, the checks album export
    makes; Immich needs a link; Apple Photos needs `applePhotosAvailable()`), `PATCH /:id` (rule, name, switches;
    widening the rule clears `confirmed_at`), `DELETE /:id` (removes the destination and its ledger; never touches
    what was sent).
  - `POST /:id/preview` (counts, sends nothing), `POST /:id/confirm` (sets `confirmed_at`, starts a run),
    `POST /:id/run`, `POST /:id/cancel`, `POST /:id/pause` and `/resume`, `GET /:id/status` (the job status).
- **Test:** each route in a Lifer build is 404 and touches nothing; a folder inside the library, a relative path, or
  an unwritable folder is a 400 with the album export wording; `run` before `confirm` is a 409; another user's
  destination is a 404.

---

## Wave 3

### MOD5-05 Folder destination

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** S.
- **Depends on:** MOD5-03.
- **Files:** `apps/api/src/publish/folder.ts`, its test.
- **What changes:** `reachable()` is "the folder exists and is writable"; the subfolder is the moment's filing folder
  relative to its rule's base (`filingFolderForCapture(captureId, 'edit')` with `path.relative` from
  `filingTarget(...).base`) or none for `flat`. `send` uses album export's `copyWithoutOverwrite` (exported from
  `albums/export.ts` already) so nothing in the folder is ever overwritten; `existing` matches by ledger path and
  SHA-1. `retire` moves the old file to the system trash (`moveToSystemTrash` in `lib/originalsWrite.ts`) only when
  its SHA-1 still matches the ledger. No sidecars: the metadata is inside the copy.
- **Test:** same name, other bytes gets " (2)"; a file the user edited in the folder is never retired; a folder on an
  unplugged drive is `waiting`; 200-character species and trip names stay within the path length limits the filing
  code already enforces.

### MOD5-06 Immich destination, desktop and server

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Depends on:** MOD5-02, MOD5-03.
- **Files:** `apps/api/src/publish/immich.ts`; `apps/api/src/integrations/immich/routes.ts`, a new
  `routes.beaver.desktop.test.ts`; tests.
- **What changes:**
  - On the desktop, `/immich/link`, `DELETE /immich/link`, `/immich/status` and `/immich/albums` answer when
    `publishAvailable`; `/immich/sync*` and `/immich/settings` (inbound) stay server-only. The Lifer desktop still
    404s everything, so `routes.desktop.test.ts` passes unedited.
  - The adapter: `reachable()` is `version()` plus `me()`; `existing` is `checkUploads`; `send` is `upload`;
    albums are Lifer's album names on the moment, created or reused by exact name (`albums()` once per run, cached);
    `retire` is `archive`, only with the switch on.
  - Unlinking Immich pauses its destinations with the reason "Link Immich again".
- **Test:** fixtures: a duplicate answer writes the ledger without uploading; an album with a 200-character name is
  reused, not created twice; two Lifer albums with the same name map to one Immich album; a 401 mid-run ends as
  `failed` with the key message and keeps the ledger.

### MOD5-07 Apple Photos destination (Mac)

- **Model:** Opus 5.5. **Review:** Opus 5.5. **Size:** M.
- **Depends on:** MOD5-03.
- **Files:** `apps/api/src/publish/applePhotos.ts`; `apps/api/src/integrations/applePhotos/scripts.ts` (a new
  `IMPORT_SCRIPT`, and `ADD_TO_ALBUM_SCRIPT`), `applePhotos.test.ts`.
- **What changes:** AppleScript, as today's keyword send, rather than PhotoKit: PhotoKit's add-only access can add
  photos but can't read them back or write keywords, and it would need native Swift in the Tauri shell, while
  `runOsascript` and its error handling (`automation_denied`, `photos_unavailable`) already work from the API.
  - `IMPORT_SCRIPT`: Photos' `import` command with `skip check duplicates true` (no dialog), into an album when the
    moment has one (`make new album` once per name), printing each new media item's id. Every path goes in as an
    argument, never into the script text, like the existing scripts.
  - Keywords are already in the copy's metadata, which Photos reads on import; the existing `SET_KEYWORDS_SCRIPT`
    runs only on an update where the file didn't change.
  - `existing` uses `LOOKUP_SCRIPT` and `pickMatch` (name and capture time). Batches of 20 with the 150 ms pause
    `send.ts` already uses. `retire` adds the keyword "Replaced" (decision 3); Photos' dictionary has no delete.
  - Available only where `applePhotosAvailable()` is true.
- **Test:** the script runner is faked as in `applePhotos.test.ts`: arguments never enter the script, a denied
  automation ends `waiting` with the existing plain message, a re-run after a lost ledger finds the photo and
  doesn't import it again.

### MOD5-08 Settings > Publish

- **Model:** Sonnet 5.5. **Review:** Opus 5.5 (it decides what is sent out). **Size:** M.
- **Depends on:** MOD5-04 (routes), and MOD5-06's Immich routes for the Immich panel.
- **Files:** `apps/web/src/pages/settings/PublishSettings.tsx`, `PublishDestinationPanel.tsx` (new);
  `apps/web/src/pages/settings/groups.ts` (a Publish group, visible when `publishAvailable`);
  `apps/web/src/pages/settings/ImmichLinkForm.tsx` (new, the link form moved out of `ImmichSettings.tsx`, which then
  uses it unchanged); `apps/web/src/locales/en.json`, `i18n/en.context.json`; tests.
- **What changes:**
  - A list of destinations, one row each: name, kind icon, one status line ("2,140 sent, 3 waiting for the
    server"), a **Publish now** button. Empty state: one line and **Add destination** (Folder, Immich, Apple Photos
    only on a Mac).
  - The panel (`SidePanel`): folder from `pickFolderNative` with `FolderBrowser` as the fallback, as
    `ExportAlbumModal.tsx` does; layout `SegmentedControl` ("Same as my library", "One folder"); modes as
    checkboxes (only modes that are on); albums as a searchable picker that holds 5,000 albums; minimum rating;
    "Hide sensitive locations" (on); "Archive replaced edits" or "Remove replaced files" (off) with one line on what
    it touches; Pause. A folder destination shows the Google Photos line from decision 6.
  - First send: the dry-run counts and **Publish** in the panel. The run then goes in the background; closing the
    panel or leaving Settings never stops it (F2, F4); progress shows on the row and in the activity indicator.
  - Long album and folder names truncate with the full name in a tooltip; 40 destinations scroll.
  - Rules touched: F2, F4, F6, F7 and the sections on states, wording, show only what applies, and shared
    components.
- **Test:** the group is absent in a Lifer build; the dry run must be accepted before a first send; widening the rule
  asks again; Apple Photos is absent off a Mac; screenshot HIG self-review as in the standing rules.

---

## Wave 4

### MOD5-09 Docs

- **Model:** Sonnet 5.5. **Review:** Sonnet 5.5. **Size:** S.
- **Depends on:** MOD5-05 to MOD5-08.
- **Files:** `docs/docs/guides/publish.md` (new), `docs/sidebars.ts`, `docs/docs/guides/immich.md` (Publish works
  from the desktop too, and what it writes), `docs/docs/privacy.md` (what leaves the computer and when),
  `docs/docs/settings.md`.
- **What changes:** what a finished edit is, the three destinations, the dry run, never deleting by default, and
  Google Photos through Drive for desktop. Short, no em dashes, invented paths.

### MOD5-10 Verification pass

- **Model:** Opus 5.5. **Review:** owner. **Size:** M.
- **Depends on:** everything above.
- **What it checks:** the Lifer build is unchanged (tests unedited, Settings screenshots match, no Publish scheduler,
  desktop Immich 404s); a Beaver desktop and a server each publish a 300,000-photo seed to a folder and a throwaway
  Docker Immich, twice, with zero sends on the second run; a sleeping NAS (folder unmounted mid-run) waits and
  catches up; a lost ledger (table emptied) re-runs with zero uploads; a sensitive species' copy has no GPS in every
  destination; nothing in the library changed (hash every original before and after). Apple Photos on a test Photos
  library, never the owner's.

---

## Blockers and surprises found in today's code

- **Immich's API moved.** Main (4.0.0-rc) no longer has `deviceAssetId`/`deviceId` on upload and makes `PATCH`
  the bulk update method, with `PUT` dropped in v5. MOD5-02 handles both by server version.
- **Loopback refused.** `lib/outboundGuard.ts` blocks `127.0.0.0/8` and `::1`, so a desktop can't reach an Immich on
  the same computer (decision 7).
- **Hash mismatch.** Lifer hashes SHA-256 (`uploads/fileFingerprint.ts:16`); Immich dedupes on SHA-1. The ledger
  keeps SHA-1 of the sent bytes; no library rehash is needed.
- **Echo risk.** Photos Lifer brought in from Immich are by reference; without the `ref_type = 'path'` filter, Publish
  would send them back. Built into `select.ts`.
- **Apple Photos can't delete or remove from an album by script.** Replacement there is add-only (decision 3).
- **No private places.** The main plan mentions skipping GPS when "the photo's place is private"; Lifer has no such
  setting, only sensitive species. Not invented here.
