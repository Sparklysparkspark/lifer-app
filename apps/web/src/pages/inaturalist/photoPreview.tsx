// The picture preview behind a card's photo, magnifier, Space and Enter: the Gallery's full viewer
// (LibraryPhotoViewer) over the card's photos, with the library controls on the ones that are yours.
import { useState } from "react";
import type { LightboxSlide } from "../../components/Lightbox";
import LibraryPhotoViewer from "../../components/LibraryPhotoViewer";

export type PreviewPhoto =
  | { kind: "local"; photoId: string }
  /** Not on this computer: iNaturalist's own preview, through Lifer. */
  | { kind: "inat"; observationId: string; photoId: string };

/** A slide plus the library photo it shows, if any, so the viewer can offer that photo's controls. */
export type PreviewSlide = LightboxSlide & { libraryPhotoId?: string };

/** Every photo, so the counter agrees with the card: the viewer only draws the one on screen. */
export function previewSlides(photos: PreviewPhoto[], caption: string): PreviewSlide[] {
  return photos.map((p) =>
    p.kind === "local"
      ? { url: `/api/photos/${p.photoId}/display`, caption, libraryPhotoId: p.photoId }
      : { url: `/api/inaturalist/observations/${p.observationId}/photos/${p.photoId}`, caption },
  );
}

/** Opens the viewer on a list of slides; `node` renders it. */
export function usePhotoPreview() {
  const [state, setState] = useState<{ slides: PreviewSlide[]; photoIds: string[]; index: number } | null>(null);
  const node = state && state.slides.length > 0 && (
    <LibraryPhotoViewer
      // An iNaturalist-only picture has no library photo ("") and stays a plain slide.
      photoIds={state.photoIds}
      slides={state.slides}
      index={state.index}
      onIndexChange={(index) => setState((prev) => (prev ? { ...prev, index } : prev))}
      onClose={() => setState(null)}
    />
  );
  // Past the end (a photo with no picture yet) falls back to the last slide.
  const open = (slides: PreviewSlide[], index = 0) =>
    setState({
      slides,
      photoIds: slides.map((s) => s.libraryPhotoId ?? ""),
      index: Math.max(0, Math.min(index, slides.length - 1)),
    });
  return { open, isOpen: state !== null, node };
}
