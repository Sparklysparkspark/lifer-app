import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Lightbox, { type LightboxSlide } from "../../components/Lightbox";
import PhotoPlaceholder from "../../components/PhotoPlaceholder";
import { fullSizeUrl, type SpeciesDetail } from "./types";
import { useSpeciesName } from "../../lib/speciesName";
import PhotoArrows from "../../components/PhotoArrows";
import { captureInfo } from "./photoGridHelpers";
import { coverClipUrls } from "../../components/CoverLoop";

function focal(value: number | string | null): number | null {
  return value == null ? null : Number(value);
}

// Your cover photo first (or the catalog reference photo), then the reference gallery as alternates.
function heroSlides(detail: SpeciesDetail): LightboxSlide[] {
  const { species, userSpecies, referencePhotos, captures } = detail;
  const slides: LightboxSlide[] = [];

  const coverCapture = captures.find((c) => c.photo_id === userSpecies?.cover_photo_id);
  const coverUrl = userSpecies?.cover_photo_id && coverCapture ? fullSizeUrl(coverCapture) : null;
  if (coverUrl && coverCapture) {
    // Your own photo: its shooting details, like anywhere else you open it.
    slides.push({
      url: coverUrl,
      captureId: coverCapture.id,
      info: captureInfo(coverCapture),
    });
    // The catalog photo stays one click away, even when the gallery has no row for it.
    if (species.reference_photo_url && !referencePhotos.some((p) => p.is_main))
      slides.push({
        url: species.reference_photo_url,
        caption: species.reference_credit,
        focalX: focal(species.reference_focal_x),
        focalY: focal(species.reference_focal_y),
      });
  } else if (species.reference_photo_url) {
    slides.push({
      url: species.reference_photo_url,
      caption: species.reference_credit,
      focalX: focal(species.reference_focal_x),
      focalY: focal(species.reference_focal_y),
    });
  }

  for (const p of referencePhotos) {
    // A row can exist without a file behind it (a failed fetch).
    if (!p.photo_url) continue;
    // Already the first slide, unless your own cover photo took its place.
    if (p.is_main && !coverUrl) continue;
    slides.push({ url: p.photo_url, caption: p.credit, focalX: focal(p.focal_x), focalY: focal(p.focal_y) });
  }
  return slides;
}

// A camera's 3:2, as wide as the page or as tall as most of the window, whichever comes first.
const FRAME = "mx-auto aspect-[3/2] w-full overflow-hidden rounded-panel";
const FRAME_STYLE = { maxWidth: "calc(75vh * 1.5)" };

export default function SpeciesHero({
  detail,
  onOpenPhoto,
}: {
  detail: SpeciesDetail;
  /** Opens your own photo in the photo grid's viewer, with every control it has there. */
  onOpenPhoto: (captureId: string) => void;
}) {
  const { t } = useTranslation();
  const speciesName = useSpeciesName();
  const slides = useMemo(() => heroSlides(detail), [detail]);
  // This viewer is only for the catalog's photos: your own opens in the grid's.
  const catalogSlides = useMemo(() => slides.filter((s) => !s.captureId), [slides]);
  const [rawIndex, setRawIndex] = useState(0);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  // A video cover kept with sound: its loop plays with sound only when the speaker button is pressed.
  const [sounding, setSounding] = useState(false);
  const loudKey = detail.userSpecies?.cover_clip_sound ? (detail.userSpecies.cover_clip_key ?? null) : null;
  // A video cover plays silently while hovered (not with reduced motion); the play badge says it's a video.
  const coverVideoId =
    detail.captures.find((c) => c.photo_id === detail.userSpecies?.cover_photo_id)?.photo_kind === "video"
      ? detail.userSpecies!.cover_photo_id
      : null;
  const [hovering, setHovering] = useState(false);
  const [still] = useState(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

  // A different set of slides starts over at the first.
  const [slideCount, setSlideCount] = useState(slides.length);
  if (slideCount !== slides.length) {
    setSlideCount(slides.length);
    setRawIndex(0);
  }
  // The render that notices the new count still has the old index, so clamp it.
  const index = slides.length === 0 ? 0 : Math.min(rawIndex, slides.length - 1);
  const slide = slides[index];
  // Which slide failed to load, so moving to another one tries again.
  const slideKey = `${index}|${slide?.url ?? ""}`;
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const failed = failedKey === slideKey;
  const videoId = slide?.captureId ? coverVideoId : null;
  const previewing = !!videoId && hovering && !still && !sounding;

  const name = speciesName(detail.species);

  if (!slide || failed)
    return (
      <div className={FRAME} style={FRAME_STYLE}>
        <PhotoPlaceholder className="h-full w-full" />
      </div>
    );

  return (
    <>
      <figure>
        {/* One fixed frame for every slide, so the page never moves while flicking through them:
            each photo whole and as large as fits, with black bars where its shape differs. */}
        <div
          // design-token: photos sit on black in both themes.
          className={`relative bg-black ${FRAME}`}
          style={FRAME_STYLE}
          onMouseEnter={() => setHovering(true)}
          onMouseLeave={() => setHovering(false)}
        >
          {/* raw-control: the whole photo frame opens the viewer, so it can't take a sized Button. */}
          <button
            type="button"
            onClick={() =>
              slide.captureId ? onOpenPhoto(slide.captureId) : setLightboxIndex(catalogSlides.indexOf(slide))
            }
            className="block h-full w-full cursor-zoom-in focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
          >
            <img
              src={slide.url}
              alt={name}
              className="h-full w-full object-contain"
              onError={() => setFailedKey(slideKey)}
            />
          </button>
          {previewing && (
            <video
              src={`/api/photos/${videoId}/video`}
              poster={slide.url}
              preload="auto"
              autoPlay
              muted
              loop
              playsInline
              disablePictureInPicture
              aria-hidden
              className="pointer-events-none absolute inset-0 h-full w-full object-contain"
            />
          )}
          {videoId && !previewing && !sounding && (
            <span
              aria-hidden
              // design-token: a scrim over photos, dark in both themes.
              className="pointer-events-none absolute left-1/2 top-1/2 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white shadow"
            >
              <svg viewBox="0 0 16 16" className="ml-0.5 h-6 w-6" fill="currentColor">
                <path d="M5 3l8 5-8 5z" />
              </svg>
            </span>
          )}
          {loudKey && slide.captureId && sounding && (
            <video
              src={coverClipUrls(loudKey).video}
              autoPlay
              loop
              playsInline
              disablePictureInPicture
              aria-hidden
              className="pointer-events-none absolute inset-0 h-full w-full object-contain"
            />
          )}
          {loudKey && slide.captureId && (
            // raw-control: a round glyph over the photo, like the cards' play button.
            <button
              type="button"
              aria-pressed={sounding}
              aria-label={sounding ? t("species.hero.stopSound") : t("species.hero.playSound")}
              title={sounding ? t("species.hero.stopSound") : t("species.hero.playSound")}
              onClick={() => setSounding((v) => !v)}
              // design-token: a scrim over photos, dark in both themes.
              className="absolute bottom-2 left-2 flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white shadow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <svg
                viewBox="0 0 16 16"
                className="h-4 w-4"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                aria-hidden
              >
                <path d="M2.5 6h2.5l3.5-3v10L5 10H2.5z" fill="currentColor" />
                {sounding ? (
                  <path d="M11 5.5a3.5 3.5 0 0 1 0 5M12.5 3.5a6 6 0 0 1 0 9" strokeLinecap="round" />
                ) : (
                  <path d="M11 6l3.5 4M14.5 6L11 10" strokeLinecap="round" />
                )}
              </svg>
            </button>
          )}
          {slides.length > 1 && (
            <>
              <PhotoArrows
                onPrevious={() => setRawIndex((index - 1 + slides.length) % slides.length)}
                onNext={() => setRawIndex((index + 1) % slides.length)}
                previousLabel={t("species.hero.previous")}
                nextLabel={t("species.hero.next")}
              />
              <span className="absolute bottom-2 right-2 rounded-badge bg-black/40 px-1.5 py-0.5 text-caption text-white">
                {index + 1} / {slides.length}
              </span>
            </>
          )}
        </div>
        {slide.caption && <figcaption className="mt-1 text-caption text-muted">{slide.caption}</figcaption>}
      </figure>
      {lightboxIndex != null && catalogSlides.length > 0 && (
        <Lightbox
          slides={catalogSlides}
          index={Math.min(lightboxIndex, catalogSlides.length - 1)}
          onIndexChange={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      )}
    </>
  );
}
