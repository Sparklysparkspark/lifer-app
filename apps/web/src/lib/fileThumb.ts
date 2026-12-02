// Small thumbnails of picked files, so a grid of thousands never holds full-size photos decoded at
// once (a 24 MP photo is about 100 MB decoded). Made as tiles come near the screen, two at a time.
import { useEffect, useState } from "react";
import { isBrowserDisplayable, isVideoFile } from "./photoFormats";

const THUMB_PX = 360;
const SLOTS = 2;
const thumbs = new WeakMap<Blob, Promise<string | null>>();
let running = 0;
const waiting: Array<() => void> = [];

async function inSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= SLOTS) await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

async function makeThumb(file: Blob): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(file, { resizeWidth: THUMB_PX, resizeQuality: "medium" });
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.8));
    return blob ? URL.createObjectURL(blob) : null;
  } catch {
    // A browser that can't resize while decoding still shows the photo, at full cost.
    return URL.createObjectURL(file);
  }
}

/** A small image of `file` (a picked file, or a preview the check sent), or null for one the browser
 *  can't show (a RAW, HEIC on most browsers, video). */
export function fileThumb(file: Blob): Promise<string | null> {
  if (file instanceof File && (isVideoFile(file) || !isBrowserDisplayable(file))) return Promise.resolve(null);
  let thumb = thumbs.get(file);
  if (!thumb) {
    thumb = inSlot(() => makeThumb(file));
    thumbs.set(file, thumb);
  }
  return thumb;
}

/** fileThumb as state: undefined while it's being made. */
export function useFileThumb(file: Blob | null): string | null | undefined {
  const [url, setUrl] = useState<string | null | undefined>(file ? undefined : null);
  useEffect(() => {
    if (!file) return;
    let live = true;
    void fileThumb(file).then((u) => live && setUrl(u));
    return () => {
      live = false;
    };
  }, [file]);
  return url;
}

/** Frees the thumbnail of a file no longer shown. */
export function dropThumb(file: Blob): void {
  const thumb = thumbs.get(file);
  thumbs.delete(file);
  void thumb?.then((url) => url && URL.revokeObjectURL(url));
}
