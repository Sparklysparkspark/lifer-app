-- Publish: places finished edits go on their own (apps/api/src/publish). Per instance, never synced.
-- An Immich destination uses the account's immich_links row, so there is no second copy of the key.
CREATE TABLE publish_destinations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind             text NOT NULL CHECK (kind IN ('folder', 'immich', 'applePhotos')),
  name             text NOT NULL,
  -- folder: { path, layout: 'library' | 'flat' }; immich: { albums: bool }.
  config           jsonb NOT NULL DEFAULT '{}',
  -- { modes, albumIds, minRating }
  rule             jsonb NOT NULL DEFAULT '{}',
  hide_sensitive   boolean NOT NULL DEFAULT true,
  retire_replaced  boolean NOT NULL DEFAULT false,
  paused           boolean NOT NULL DEFAULT false,
  -- Null until the first dry run is accepted; nothing is sent before.
  confirmed_at     timestamptz,
  last_run_at      timestamptz,
  last_state       text NOT NULL DEFAULT 'idle' CHECK (last_state IN ('idle', 'sent', 'waiting', 'failed')),
  last_reason      text,
  last_counts      jsonb,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX publish_destinations_user_idx ON publish_destinations (user_id);
