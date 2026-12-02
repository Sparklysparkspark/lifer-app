-- Photos in both Lifer and a Lightroom Classic catalogue: each fix the user makes from the
-- catalogue import page is one batch Undo can reverse.
CREATE TABLE lightroom_in_both_batches (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  undone_at       timestamptz NULL,
  -- Lifer's own copies the batch made redundant are deleted once it is past the Trash window.
  purged_at       timestamptz NULL,
  relink_batch_id uuid NULL REFERENCES relink_batches(id) ON DELETE SET NULL,
  -- What Undo puts back: managed copies, merged captures' albums, species and tags.
  undo            jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_lightroom_in_both_batches_user ON lightroom_in_both_batches (user_id, created_at DESC);

-- The user's answer for one Lightroom file and one Lifer capture, so it isn't asked again.
CREATE TABLE lightroom_in_both_choices (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Lower case, forward slashes, as the catalogue read compares paths.
  lr_path    text NOT NULL,
  capture_id uuid NOT NULL REFERENCES captures_all(id) ON DELETE CASCADE,
  choice     text NOT NULL CHECK (choice IN ('keep', 'same', 'different', 'separate')),
  batch_id   uuid NOT NULL REFERENCES lightroom_in_both_batches(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, lr_path, capture_id)
);
