-- One "Import anyway" on photos left out as not wildlife, so it can be undone: each file's row as
-- it was, and the capture importing it made.
CREATE TABLE set_aside_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE set_aside_import_batch_files (
  batch_id uuid NOT NULL REFERENCES set_aside_import_batches(id) ON DELETE CASCADE,
  set_aside_id uuid NOT NULL,
  snapshot jsonb NOT NULL,
  capture_id uuid,
  PRIMARY KEY (batch_id, set_aside_id)
);
ALTER TABLE set_aside_files ADD COLUMN import_batch_id uuid REFERENCES set_aside_import_batches(id) ON DELETE SET NULL;
