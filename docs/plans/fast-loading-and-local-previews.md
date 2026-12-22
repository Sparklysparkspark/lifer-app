# Fast loading and local previews

Goal: photos load as fast as a local culling app, and a desktop app connected to a server over a slow link (a NAS over Tailscale) browses at local speed.

## What Lifer already does

Most of the usual techniques are already in place, so this plan only adds what is missing.

| Technique                                                                                                                    | Where                                                      |
| ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Small then sharp: 400 px thumbnail first, the 1,024 px medium copy or the 2,560 px display image only when the tile needs it | `ProgressiveImg.tsx`                                       |
| Nothing loads until a tile is about a screen away                                                                            | `ProgressiveImg.tsx` (IntersectionObserver, 800 px margin) |
| A sharp copy already shown paints at once when a tile comes back                                                             | `ProgressiveImg.tsx` `shownSources`                        |
| Grid rows mount only near the screen                                                                                         | `MasonryGrid.tsx` `useWindowRange`                         |
| Viewer decodes off the main thread and keeps two neighbours each way decoded, within 192 MB                                  | `Lightbox.tsx` `useDecodedPhotos`                          |
| The copy the grid drew holds the viewer's place until the full photo decodes                                                 | `Lightbox.tsx` `sharpestShown`                             |
| Renditions cached for an hour, then shown stale while rechecked (ETag, 304)                                                  | `lib/cachedFile.ts` `RENDITION_CACHE_CONTROL`              |
| Species cards fetched ahead of mounting                                                                                      | `GroupedSpeciesGrid.tsx` `preload`                         |

Measured rendition sizes on real camera photos (`data/lifer`, 14 photos): thumbnail 15 KB, medium 63 KB, display 344 KB on average.

## What was missing

1. **Loads that fall behind are not cancelled.** A tile that came near the screen keeps its thumbnail request even after a fast scroll moves on, and unmounted rows leave theirs running. On a slow link the tiles where the scroll stops wait behind every tile it passed. The sharp-copy upgrade already cancels; the first load does not.
2. **No priority.** The open photo in the viewer competes with its four neighbours' preloads for the same few connections, and the grid's sharp upgrades compete with thumbnails of tiles that have nothing yet.
3. **Every image crosses the network.** In remote mode the window shows the server's own page, so every thumbnail, medium copy and display image comes from the server. The browser cache helps only within its own size and the hour before revalidation. Over Tailscale each image costs a round trip plus transfer, and a grid of 60 tiles over six connections is ten round trips before the screen is full.

## Changes

### Web (all modes)

- **Cancel what falls behind** (`ProgressiveImg.tsx`): a tile whose first image has not loaded drops its source when it leaves the near zone or unmounts, and asks again when it comes back.
- **Priority** (`ProgressiveImg.tsx`, `Lightbox.tsx`): the open photo is `fetchpriority="high"`, neighbour preloads and grid sharp upgrades are `low`, so first pictures win.

### Desktop remote mode: local preview cache

Where the cache lives was the main choice.

| Option                                                                                | Verdict                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Service worker plus Cache Storage on the server's page                                | Rejected. Both need a secure context; a NAS reached as `http://100.x.y.z` or `http://nas` is not one, and WKWebView's service worker support outside app-bound domains is unreliable.                  |
| IndexedDB blobs in the page                                                           | Rejected. Every image becomes a blob URL made on the main thread, quotas vary by platform and are evicted without notice, and nothing can prefill it while the page is closed.                         |
| The local API (`127.0.0.1:4310`) serving the mirror                                   | Rejected. Any program or website on the computer could read the user's photos from an open loopback port without a session.                                                                            |
| **A custom protocol in the desktop shell (`lifer-preview://`) with an on-disk cache** | **Chosen.** Only the app's own window can load it, it runs off the main thread in Rust, it can use the link key the shell already holds, and it can read the mirror the shell's library already keeps. |

How it works:

1. The page asks the shell for `preview_cache_config` once after sign-in. The shell answers only on the connected server's own page, with the protocol base, the preview size and the id of the account its link key belongs to (learned once from `GET /api/sync/link/user` with that key and kept in the link file). The page turns the cache on only when that account is the one signed in, so another account on the same server never goes through the cache.
2. `ProgressiveImg`, the viewer and species cards map `/api/photos/:id/{thumb,medium,card,display}` to `lifer-preview://localhost/:id/:kind?u=<account>` (Windows: `http://lifer-preview.localhost/...`), for the kinds the chosen size covers. Originals, full renders, video and HDR always go to the server.
3. The shell answers from, in order: its cache, the mirror the library on this computer already keeps (`app-data/thumb`, `app-data/medium`), or the server, fetched with the link key from the server's verified address (`trusted_base`, the same check sync uses) and stored.
4. **Freshness.** A rendition can be rewritten under the same id (a re-import, a RAW developed later). A local copy is served at once and, at most once an hour per image, rechecked in the background with `If-Modified-Since`; a changed one replaces the cached file. A re-crop is a new `card` URL, a new version a new photo id, so both are new keys.
5. **Isolation.** Files sit under `<cache>/<server instance id>/<link key id>/`. A request whose `u` is not the link's account is refused. Dropping the link (sign out, switching servers) deletes that server's folder. Responses carry no CORS header, so a companion app's frame can't read their pixels.
6. **Bounded.** Settings > Sync chooses the limit (1 to 50 GB, default 5 GB). When a write passes it, the least recently shown files go until it's at 90 percent, in the background. Clear empties it, in the background. The mirror's files are never evicted or cleared here: they are the offline library.
7. **Size presets.** Small (thumbnails), Medium (adds the 1,024 px grid copy and card squares, the default), Large (adds the 2,560 px display image, so the viewer opens from disk). Zoom and "View full size" still fetch the original from the server.
8. **Prefill.** The mirror already downloads every photo's thumbnail (and the medium copy when "Keep medium previews too" is on) in the background every 30 minutes, and the protocol reads those files directly, so there is no second download. Larger copies fill as they are viewed; the viewer's neighbour preloads put the next photos in ahead of time.
9. **Offline.** When the server can't be reached the app already switches to the library on this computer, which shows the mirror. While connected, a failed recheck keeps the local copy. Anything the protocol can't serve falls back to the server's own URL in the page, so a broken cache can never hide a photo.

### API

- `GET /api/sync/link/user` (sync scope): the account a link key belongs to.
- CSP `img-src` allows `lifer-preview:` and `http://lifer-preview.localhost`.

## Not done

- No full-library prefill of medium or display copies: at 63 KB and 344 KB a photo, a 200,000-photo library would be 13 GB and 69 GB. The mirror's thumbnails cover browsing; bigger copies fill as you go.
- No screen-sized viewer copy (a 3,840 px copy on big Retina screens): the display image is 2,560 px and is not the bottleneck.
- The browser's own cache is left as it is.

## Unverified

- Real Tailscale latency and Windows and Linux webviews: built and unit tested on macOS only.
- A server reached over `https`: a page on https loading a custom scheme image may be treated as mixed content by some webviews. The page then falls back to the server's URLs on the first failure, so nothing breaks, but the cache would not help there.
- Clock skew: rechecks compare the server's file time with when this computer saved its copy, so a clock far behind the server's can keep a re-rendered preview until the next change.
