import { useTranslation } from "react-i18next";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { cropToImageStyle } from "../lib/crop";
import { formatDuration, formatNumber } from "../lib/format";
import { useEnterToConfirm } from "../hooks/useEnterToConfirm";
import {
  COVER_CLIP_DEFAULT_SECONDS,
  COVER_CLIP_MAX_SECONDS,
  COVER_CLIP_MIN_SECONDS,
  MIN_CARD_CROP_PERCENT,
  defaultCoverClip,
} from "@lifer/shared";
import Modal from "./Modal";
import Button from "./Button";
import FormMessage from "./FormMessage";
import Slider from "./Slider";
import Checkbox from "./Checkbox";

/** A video cover: the video to frame, and its loop so far (seconds). */
export interface CoverClipInput {
  videoUrl: string;
  duration: number | null;
  start: number | null;
  end: number | null;
  /** Keep sound: the loop keeps its audio for the species page. Cards always play it silent. */
  sound: boolean;
}

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const tenth = (n: number) => Math.round(n * 10) / 10;

// Move-and-resize square crop over a photo. The box lives in on-screen pixels and converts to
// the stored width-relative percentages only at save time. Callers persist via onSave/onReset.
// With `clip`, the crop is drawn over the video and sliders pick the loop's start and length.
export default function CardCropEditor({
  photoUrl,
  initialX,
  initialY,
  initialSize,
  clip,
  onClose,
  onSave,
  onReset,
}: {
  photoUrl: string;
  initialX: number | null;
  initialY: number | null;
  initialSize: number | null;
  clip?: CoverClipInput;
  onClose: () => void;
  onSave: (crop: {
    x: number;
    y: number;
    size: number;
    clipStart?: number;
    clipEnd?: number;
    clipSound?: boolean;
  }) => Promise<void>;
  onReset: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const imgRef = useRef<HTMLImageElement & HTMLVideoElement>(null);
  const previewRef = useRef<HTMLVideoElement>(null);
  // A video the webview can't play (drive offline, unplayable codec): the crop is framed on the poster.
  const [videoFailed, setVideoFailed] = useState(false);
  const asVideo = !!clip && !videoFailed;
  const [duration, setDuration] = useState<number | null>(clip?.duration ?? null);
  const fallback = defaultCoverClip(clip?.duration ?? null);
  const [start, setStart] = useState(clip?.start ?? fallback.start);
  const [length, setLength] = useState(
    clip?.start != null && clip.end != null ? clip.end - clip.start : fallback.end - fallback.start,
  );
  const [still] = useState(reducedMotion);
  const [sound, setSound] = useState(clip?.sound ?? false);
  const [imgSize, setImgSize] = useState<{ width: number; height: number } | null>(null);
  const [box, setBox] = useState<{ left: number; top: number; size: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dragRef = useRef<{ mode: "move" | "resize"; startX: number; startY: number; box: typeof box } | null>(null);

  function handleImageLoad() {
    const el = imgRef.current;
    if (!el) return;
    const rect = { width: el.clientWidth, height: el.clientHeight };
    setImgSize(rect);

    const maxSize = Math.min(rect.width, rect.height);
    if (initialX != null && initialY != null && initialSize != null) {
      // Clamped so a crop saved before the minimum existed opens at a size Save will accept.
      const size = (initialSize / 100) * rect.width;
      setBox(clamp({ left: (initialX / 100) * rect.width, top: (initialY / 100) * rect.width, size }, rect));
    } else {
      // Default: the largest centered square that fits inside the photo.
      setBox({ left: (rect.width - maxSize) / 2, top: (rect.height - maxSize) / 2, size: maxSize });
    }
  }

  function clamp(
    next: { left: number; top: number; size: number },
    bounds = imgSize,
  ): { left: number; top: number; size: number } {
    if (!bounds) return next;
    // The same floor automatic crops use, relative to the photo so it doesn't depend on screen size.
    const size = Math.min(
      Math.max(next.size, (MIN_CARD_CROP_PERCENT / 100) * bounds.width),
      Math.min(bounds.width, bounds.height),
    );
    const left = Math.min(Math.max(next.left, 0), bounds.width - size);
    const top = Math.min(Math.max(next.top, 0), bounds.height - size);
    return { left, top, size };
  }

  function startDrag(e: ReactPointerEvent, mode: "move" | "resize") {
    e.stopPropagation();
    (e.target as Element).setPointerCapture(e.pointerId);
    dragRef.current = { mode, startX: e.clientX, startY: e.clientY, box };
  }

  function handlePointerMove(e: ReactPointerEvent) {
    const drag = dragRef.current;
    if (!drag || !drag.box) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;

    if (drag.mode === "move") {
      setBox(clamp({ ...drag.box, left: drag.box.left + dx, top: drag.box.top + dy }));
    } else {
      // Resize anchored at the box's top-left corner, dragging the bottom-right handle.
      const delta = Math.max(dx, dy);
      setBox(clamp({ ...drag.box, size: drag.box.size + delta }));
    }
  }

  function endDrag() {
    dragRef.current = null;
  }

  // The loop never runs past the video's end; a clip shorter than the minimum loops whole.
  const total = duration ?? start + COVER_CLIP_DEFAULT_SECONDS;
  const minLength = Math.min(COVER_CLIP_MIN_SECONDS, total);
  const maxLength = Math.max(minLength, Math.min(COVER_CLIP_MAX_SECONDS, total - start));
  const shownLength = Math.min(Math.max(length, minLength), maxLength);
  const end = start + shownLength;

  // The big frame shows the start frame; the preview loops start to end.
  useEffect(() => {
    if (asVideo && imgRef.current && imgSize) imgRef.current.currentTime = start;
  }, [asVideo, start, imgSize]);
  useEffect(() => {
    const v = previewRef.current;
    if (!v) return;
    v.currentTime = start;
    if (!still) void v.play().catch(() => {});
  }, [start, still, imgSize]);

  async function save() {
    if (!box || !imgSize) return;
    setSaving(true);
    setError(null);
    try {
      await onSave({
        x: (box.left / imgSize.width) * 100,
        y: (box.top / imgSize.width) * 100,
        size: (box.size / imgSize.width) * 100,
        ...(clip ? { clipStart: tenth(start), clipEnd: tenth(end), clipSound: sound } : {}),
      });
      onClose();
    } catch {
      setError(t("ui.cropEditor.saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function resetCrop() {
    setSaving(true);
    setError(null);
    try {
      await onReset();
      onClose();
    } catch {
      setError(t("ui.cropEditor.resetFailed"));
    } finally {
      setSaving(false);
    }
  }

  useEnterToConfirm(save, !saving && !!box);

  const previewCrop =
    box && imgSize
      ? {
          x: (box.left / imgSize.width) * 100,
          y: (box.top / imgSize.width) * 100,
          size: (box.size / imgSize.width) * 100,
        }
      : null;

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={t("ui.cropEditor.title")}
      description={clip ? t("ui.cropEditor.videoInstructions") : t("ui.cropEditor.instructions")}
      footerStart={
        <Button variant="ghost" onClick={resetCrop} disabled={saving}>
          {t("ui.cropEditor.reset")}
        </Button>
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button onClick={save} loading={saving} disabled={!box}>
            {saving ? t("common.saving") : t("common.save")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 sm:flex-row">
        <div
          className="relative flex-1 select-none overflow-hidden rounded-control"
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          {asVideo ? (
            <video
              ref={imgRef}
              src={clip.videoUrl}
              muted
              playsInline
              preload="auto"
              className="w-full"
              onLoadedMetadata={(e) => {
                if (Number.isFinite(e.currentTarget.duration)) setDuration(e.currentTarget.duration);
                handleImageLoad();
              }}
              onError={() => {
                setImgSize(null);
                setBox(null);
                setVideoFailed(true);
              }}
            />
          ) : (
            <img ref={imgRef} src={photoUrl} alt="" className="w-full" draggable={false} onLoad={handleImageLoad} />
          )}
          {box && (
            <div
              onPointerDown={(e) => startDrag(e, "move")}
              className="absolute cursor-move border-2 border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.4)]"
              style={{ left: box.left, top: box.top, width: box.size, height: box.size }}
            >
              <div
                onPointerDown={(e) => startDrag(e, "resize")}
                className="absolute -bottom-1.5 -right-1.5 h-4 w-4 cursor-nwse-resize rounded-full border-2 border-stone-900 bg-white"
              />
            </div>
          )}
        </div>
        <div className="w-32 shrink-0">
          <p className="mb-1 text-footnote text-muted">{t("ui.cropEditor.preview")}</p>
          <div className="relative aspect-square w-full overflow-hidden rounded-control bg-surface-muted">
            {previewCrop &&
              (asVideo ? (
                <video
                  ref={previewRef}
                  src={clip.videoUrl}
                  muted
                  playsInline
                  aria-hidden
                  onTimeUpdate={(e) => {
                    if (e.currentTarget.currentTime >= end) e.currentTarget.currentTime = start;
                  }}
                  onEnded={(e) => {
                    e.currentTarget.currentTime = start;
                    if (!still) void e.currentTarget.play().catch(() => {});
                  }}
                  style={cropToImageStyle(previewCrop.x, previewCrop.y, previewCrop.size)}
                />
              ) : (
                <img src={photoUrl} alt="" style={cropToImageStyle(previewCrop.x, previewCrop.y, previewCrop.size)} />
              ))}
          </div>
        </div>
      </div>
      {asVideo && (
        <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_12rem]">
          <label className="flex min-w-0 flex-col gap-1 text-footnote text-muted">
            <span className="flex justify-between gap-2">
              <span>{t("ui.cropEditor.loopStart")}</span>
              <span className="tabular-nums text-ink">{formatDuration(start)}</span>
            </span>
            <Slider
              value={start}
              min={0}
              max={Math.max(0, tenth(total - minLength))}
              step={0.1}
              valueText={formatDuration(start)}
              onChange={(v) => setStart(v)}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-footnote text-muted">
            <span className="flex justify-between gap-2">
              <span>{t("ui.cropEditor.loopLength")}</span>
              <span className="tabular-nums text-ink">
                {t("ui.cropEditor.seconds", { n: formatNumber(shownLength, { maximumFractionDigits: 1 }) })}
              </span>
            </span>
            <Slider
              value={shownLength}
              min={tenth(minLength)}
              max={tenth(maxLength)}
              step={0.1}
              disabled={maxLength <= minLength}
              valueText={t("ui.cropEditor.seconds", { n: formatNumber(shownLength, { maximumFractionDigits: 1 }) })}
              onChange={(v) => setLength(v)}
            />
          </label>
          <Checkbox checked={sound} onChange={setSound} description={t("ui.cropEditor.keepSoundHint")}>
            {t("ui.cropEditor.keepSound")}
          </Checkbox>
        </div>
      )}
      {clip && videoFailed && <p className="mt-3 text-footnote text-muted">{t("ui.cropEditor.videoUnavailable")}</p>}
      <FormMessage error={error} className="mt-3" />
    </Modal>
  );
}
