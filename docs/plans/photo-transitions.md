# Photo transitions like Apple Photos (phone app)

Planned 2026-12-01 by a Fable planning agent, read only. Not yet built. Timings are observations of
Photos on iOS 26 and starting points for tuning, not Apple-published values.

## Today

- Reanimated is not installed; only react-native-worklets 0.13 is present and unused.
- Viewer is a `transparentModal` with `animation: "fade"` (`navigation/Root.tsx`), so the grid stays
  mounted underneath. Drag to dismiss uses RN `Animated` with `Gesture.Pan().runOnJS(true)` (every move
  crosses to JS) and closes by sliding down 180 ms; it never returns to the tile.
- Pager is a `FlatList` (`windowSize` 3). Each page starts on the blurred thumbnail, then swaps to the
  display copy; `media.display()` is async even when the file is on disk.
- Grid row heights and offsets are precomputed (`photos/layout.ts`), so any tile's frame is pure math.
  Pinch is JS driven and stepped (`photos/pinch.ts`), with a short opacity dip.
- Thumbnails are available synchronously (`media.thumb(id)`); display copies are not.

## What Photos does

1. Open: the tapped cell hides and the image grows from the cell to its aspect-fit frame, the square
   crop opening out to the full shape; backdrop and controls fade in. One spring of about 0.35 to
   0.45 s, no visible bounce, interruptible.
2. Close: the photo follows the finger, shrinks with distance, the backdrop fades in proportion and the
   controls vanish. On release, distance plus velocity decide; it springs into its cell carrying the
   finger's velocity, the grid already scrolled to it. The close button plays the same flight.
3. Paging: native paging with a small gap; the low-resolution image is on screen from the first frame
   at its final size, and the sharp copy replaces it in place with no blur or resize.
4. Grid pinch: the grid scales live around the pinch point, crossfades to the next density, and
   settles with a spring on release.

## Approach

Keep the transparent modal, compute the tile frame from the grid's own layout math, and animate with
RN `Animated` (native driver) fed by gesture-handler's native `Animated.event`
(`dispatchesAnimatedEvents` in gesture-handler 3.3), so the drag runs off the JS thread. No new
dependency; Android uses the same path.

Rejected: iOS's native zoom transition (not exposed by react-native-screens 4.30.1, iOS only, doesn't
fit a transparent modal); Reanimated shared element transitions (not installed, experimental on the new
architecture). Reanimated for gestures and springs stays the fallback if interrupting a spring mid-flight
feels clumsy after Stage 2.

- Frames: `PhotoGrid` exposes `frameOf(index)` (window coordinates from `rowOfPhoto`, offsets, heights,
  widths, scroll offset, header height and one `measureInWindow` of the list), `reveal(index)` and
  `hide(photoId | null)`.
- Bridge: `photos/zoomOrigin.ts` holds the active grid's handle; route params stay `{ ids, index }`.
  With no grid registered (species hero, reference gallery) the viewer keeps today's fade.
- Crop morph with transforms only: a clip view sized to the final aspect-fit rect, scaled non-uniformly
  to the tile rect, the image inside counter-scaled so it never distorts; one progress value drives
  translate, scales and backdrop opacity.
- First frame needs the tile frame, the photo's aspect ratio (already on grid photos) and the
  thumbnail URI.

## Stages (each ships on its own)

1. Frame math and open: `photos/zoomFrame.ts` (`tileFrame`, `fitRect`, `morph`) with vitest tests;
   the bridge; Viewer `animation: "none"` and an open spring from the tile, the source tile hidden.
   Reduce Motion: 150 ms crossfade.
2. Close into the tile: native `Animated.event` drag; release decided by `shouldDismiss`; on dismiss
   `reveal`, `frameOf`, spring there with release velocity, then `goBack()`. Close button and the
   accessibility escape use the same path. Paging keeps the grid revealed on the current photo.
3. Fluid paging: no blur; thumbnail underneath and display copy on top in the same `contain` box with a
   short crossfade; `media.displayNow(id)` reads cached display paths synchronously; warm the
   neighbours; a page gap via `snapToInterval`.
4. Grid pinch: live scale of the grid wrapper around the focal point (rubber-banded about 0.7 to 1.5),
   `pinchGate` still deciding steps, scale rebased by `newColumns / oldColumns` at a step, spring back
   on release; hide badges and ignore taps while pinching (from the Immich branch).

## Performance, accessibility, tests

- Only transforms and opacity, natively driven; no per-tile measuring; no React renders during a drag
  or pinch except at a column step.
- Reduce Motion: crossfades instead of flights; pinch keeps today's instant step.
- VoiceOver focus returns to the source tile after close; escape and labels unchanged.
- Tests: `zoomFrame.test.ts` (each column count, headings, aspect mode, header offset, off-screen rows,
  morph end points), a pinch rebase case. Device checks at 120 Hz and on a mid-range Android: first,
  last and partly hidden rows; page 50 photos then close; rotation; 16 columns; Reduce Motion;
  VoiceOver; videos; a 60,000 photo library.

## Risks

Spring values and a possible one-frame flicker at a column swap are unproven until run on a device.
