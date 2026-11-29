// The viewer over a page's own list of photos (a Stats chart's set, a Year in Review row), with the
// standard controls on each one that's in the library.
import Lightbox, { type LightboxSlide } from "./Lightbox";
import { useLibrarySlides } from "../hooks/useLibrarySlides";

export default function LibraryPhotoViewer({
  photoIds,
  slides,
  index,
  onIndexChange,
  onClose,
  onChanged,
}: {
  /** The photo each of `slides` shows, in order. */
  photoIds: readonly string[];
  slides: LightboxSlide[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  /** Refreshes the page after a photo is rated, corrected or deleted. */
  onChanged?: () => void;
}) {
  const shown = useLibrarySlides(photoIds, slides, onChanged);
  if (shown.length === 0) return null;
  return (
    <Lightbox
      slides={shown}
      index={Math.min(index, shown.length - 1)}
      onIndexChange={onIndexChange}
      onClose={onClose}
    />
  );
}
