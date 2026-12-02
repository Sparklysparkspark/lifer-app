# photo-grid

The photo grid (Gallery, album, trip and search results) as a native view, so scrolling, thumbnails and the pinch
between column counts run on the UI thread as in Photos. iOS: `UICollectionView` (`ios/`). Android: a
`RecyclerView` of rows (`android/`), each row one view drawing its tiles, with a virtual accessibility node per
tile. Both implement the contract below.

JS side: `src/photos/NativePhotoGrid.tsx` (the wrapper), `src/photos/nativeGridView.ts` (types),
`src/photos/gridData.ts` (payload builders), `src/photos/layout.ts` (the row math, shared by every platform).

## Data in

Bulk data goes through view methods, not props, so 60,000 photos cross once.

`setItems(items)`, whenever the photo list changes. Drops every layout; JS sends them again.

| field      | type       | meaning                                                               |
| ---------- | ---------- | --------------------------------------------------------------------- |
| `ids`      | `string[]` | photo ids in grid order                                               |
| `labels`   | `string[]` | each tile's spoken label ("Mute Swan, 2 September 2026")              |
| `video`    | `bool[]`   | play glyph in the corner (not drawn on dense grids)                   |
| `titles`   | `string[]` | each month's heading ("May 2026"), indexed by a heading row's `month` |
| `places`   | `string[]` | the place after the heading, `""` for none                            |
| `thumbDir` | `string`   | thumbnail folder, a path or `file://` URI (see Thumbnails)            |

`setLayout(layout)`, one per grid: the one on screen first, then every other column count on `ladder`, nearest
first, a tick apart. Rows come from `buildGrid` in layout.ts, so heading placement, square rows and photos kept in
their shape at 1 and 2 across are decided once, in TS.

| field    | type       | meaning                                                          |
| -------- | ---------- | ---------------------------------------------------------------- |
| `key`    | `number`   | column count, or `0` for the aspect-ratio grid                   |
| `width`  | `number`   | width it was laid out for (the view's width)                     |
| `cell`   | `number`   | square side when every tile is square; `0` when `widths` is sent |
| `kind`   | `number[]` | per row: `0` photos, `1` month heading                           |
| `height` | `number[]` | per row height in points                                         |
| `first`  | `number[]` | per row index of its first photo (a heading: the next photo's)   |
| `count`  | `number[]` | per row photo count (`0` for a heading)                          |
| `month`  | `number[]` | per row month index for a heading, else `-1`                     |
| `widths` | `number[]` | per photo width, only when `cell` is `0`                         |

A photo's frame: row `r` holding photo `i` starts at the sum of the heights above it; x is `(i - first[r]) * cell`
or the sum of `widths` of the row's earlier photos. A heading spans the full width. The tile's picture is inset by
1 pt (0.5 pt from `denseFrom` columns).

## Props

`columns` (on `ladder`), `aspect` (show grid `0`), `ladder` (`[1, 2, 3, 5, 7, 9, 12, 16]`), `denseFrom` (12),
`insetTop` (room under a title laid over the grid), `insetBottom` (tab bar clearance), `automaticInsets` (also
clear system bars, for grids under a navigation bar), `headerHeight` (height of the React header child),
`pinchEnabled`, `refreshEnabled`, `refreshing`, `gridStyle` (colours as processed colour numbers: `canvas`,
`placeholder`, `ink`, `muted`; `titleSize`, `placeSize`, `padding`).

Month headings scroll with their rows and never stick: the Gallery's title names the month at the top instead.

The one child is the React list header: it is mounted inside the scrolling content above the first row, so rows
start at `headerHeight`.

When `columns`/`aspect` change from JS (the View menu, a rotation's new layouts), the photo at the top of the view
stays where it is. New photos keep the scroll offset.

## Events

| event          | payload                    | when                                                                 |
| -------------- | -------------------------- | -------------------------------------------------------------------- |
| `onTap`        | `{ index }`                | a tile tapped (never during a pinch)                                 |
| `onVisible`    | `{ first, last }`          | first and last photo in view changed, from just below `insetTop`     |
| `onGridScroll` | `{ y, max, viewport }`     | scrolled; `y` is 0 at rest at the top (below `insetTop`), about 30/s |
| `onColumns`    | `{ columns }`              | a pinch settled on another column count                              |
| `onThumbs`     | `{ need: [i], drop: [i] }` | thumbnails missing on disk that came into view, or left it unfetched |
| `onRefresh`    | `{}`                       | pulled to refresh                                                    |

## Methods

`thumbsReady(indices)`, `scrollTo(y, animated)` (`y` as in `onGridScroll`), `setHidden(index)` (`-1` for none;
the viewer draws that photo over its tile), `focus(index)` (screen reader to that tile after the viewer closes).

Tile frames for the viewer's zoom are not asked of the native side: JS computes them from the same rows
(`zoomFrame.ts tileFrame`) and the offset from `onGridScroll`, so `frameOf` stays synchronous.

## Thumbnails

A photo's thumbnail is `<thumbDir>/<id with every ~ replaced by _>.img` (`mediaPath` in src/media/cache.ts; the
folder is rebuilt from the app container each launch because iOS moves it on update). The native side decodes it
off the main thread, downsampled to the cell (short side in steps of 96, 192, 384, 768 px), keeps decodes in a
memory cache (iOS: `NSCache`, Android: `LruCache`, 160 MB) and prefetches ahead of the scroll. A placeholder (`placeholder` colour)
shows until it lands.

A file that is not there is asked for once through `onThumbs.need`; JS fetches it from the hub and answers with
`thumbsReady`, and the cell reloads. A tile that scrolls away still waiting goes in `onThumbs.drop` so JS can stop
the download; showing it again asks again.

## Pinch

As in Photos: scale, then snap. No tile ever moves on its own; the grid moves as one picture.

- While the fingers move, the whole grid (one transform on the scrolling view) scales about where they met,
  following them 1:1 between 0.6x and 1.6x and giving only a quarter as much beyond.
- Neighbours are the counts next to the current one on `ladder` (an aspect grid sits at `columns`). `ratio` is how
  much bigger the photo under the fingers is in the neighbour (by area). The grid snaps to a neighbour once its
  drawn scale passes `ratio ^ 0.6` (a little past half way, so a wobble just after a snap does not snap back).
- A snap switches to the neighbour at once (no animation of tiles), scrolled so the point of the photo under the
  fingers stays under them:
  `offset = top + frame.y + u * frame.height - fingersY`, `u` being where the fingers are within the tile (0 to 1),
  clamped to what can scroll. The grid is then drawn at `drawn / newTileWidth` so that photo keeps its on-screen
  size, plus a sideways offset that keeps it under the fingers; both spring away (critically damped, no bounce,
  about 0.25 s) while the fingers keep scaling from where they are. A light haptic tick marks each snap.
- A long pinch keeps snapping, re-anchoring at each step.
- Letting go: a flick that would pass a threshold in the next 0.12 s snaps; then the scale springs back to 1.
  Below the threshold it springs back to 1 on the same count. Then `onColumns` reports any new count.
- At pinch start the neighbours' tiles around the fingers are decoded, so a snap draws them at once.
- Reduce Motion: no scaling; one step lands at once at a 1.3x squeeze, anchored the same way.
- Scrolling is off while pinching; a pinch during the settle carries on from what is on screen.

Android pinches the way Immich's timeline does: the photo under the fingers is found when they land; the grid on
screen scales around the fingers; both neighbouring counts' thumbnails around that photo (about a screen and a
half) are decoded at their size; the step happens where the damped log of the scale (0.65) passes half way, after
those thumbnails land or 150 ms; the new grid is scrolled so the photo stays under the fingers and is drawn scaled
by what is left of the pinch, shifted sideways only as far as it still covers the width. A long pinch chains steps.
Letting go settles the scale to 1 in 0.3 s. Remove animations (animator duration scale 0): one step at a 1.3x
squeeze, no scaling. Android's `automaticInsets` does nothing: JS sends the bars' room as insets.

The iOS math (`GridModel.swift`, `GridMath`) has tests: `cd ios && swiftc -o /tmp/grid-tests GridModel.swift
Tests/main.swift && /tmp/grid-tests`. Android (`GridModel.kt`): `cd ../../android && ./gradlew :photo-grid:testDebugUnitTest` from
`apps/mobile/modules/photo-grid`, after a prebuild.
