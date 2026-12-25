// Publish: finished edits sent on their own to a folder, Immich or Apple Photos.
import type { Mode } from "./modes.js";

export const DESTINATION_KINDS = ["folder", "immich", "applePhotos"] as const;
export type DestinationKind = (typeof DESTINATION_KINDS)[number];

export interface PublishRule {
  /** Null: every mode that's on, including ones turned on later. */
  modes: Mode[] | null;
  /** Empty: no album filter. */
  albumIds: string[];
  /** Null: any rating. */
  minRating: number | null;
}

export const DEFAULT_PUBLISH_RULE: Readonly<PublishRule> = Object.freeze({
  modes: null,
  albumIds: [],
  minRating: null,
});

// The counts a preview or run reports, shared by the API and the web.
export const PUBLISH_COUNT_KEYS = [
  "toSend",
  "alreadyThere",
  "noEdit",
  "sensitive",
  "waiting",
  "sent",
  "failed",
] as const;
export type PublishCountKey = (typeof PUBLISH_COUNT_KEYS)[number];
export type PublishCounts = Record<PublishCountKey, number>;
