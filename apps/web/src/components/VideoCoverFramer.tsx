import { useEffect, useState } from "react";
import { api, apiPath } from "../api/client";
import CardCropEditor from "./CardCropEditor";

// Making a video the featured photo opens the loop picker straight away, wherever it happened.

interface FrameRequest {
  speciesId: string;
  photoId: string;
  /** After a save, so the page showing the cover can reload it. */
  onSaved?: () => void;
}

let show: ((r: FrameRequest) => void) | null = null;

/** Opens the loop picker for a video that just became its species' featured photo. */
export function frameVideoCover(request: FrameRequest): void {
  show?.(request);
}

/** Mounted once, near the app's root. */
export function VideoCoverFramerHost() {
  const [request, setRequest] = useState<FrameRequest | null>(null);
  useEffect(() => {
    show = setRequest;
    return () => {
      show = null;
    };
  }, []);
  if (!request) return null;
  const { speciesId, photoId, onSaved } = request;
  // Errors propagate so CardCropEditor stays open and shows them.
  const save = async (body: object) => {
    await api.patch(apiPath("/species/{id}/card-crop", { id: speciesId }), { ...body, photoId });
    onSaved?.();
  };
  return (
    <CardCropEditor
      key={photoId}
      photoUrl={`/api/photos/${photoId}/display`}
      initialX={null}
      initialY={null}
      initialSize={null}
      clip={{ videoUrl: `/api/photos/${photoId}/video`, duration: null, start: null, end: null, sound: false }}
      onClose={() => setRequest(null)}
      onSave={save}
      onReset={() => save({ reset: true })}
    />
  );
}
