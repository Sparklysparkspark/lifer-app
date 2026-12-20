-- A file whose move keeps failing waits longer each time instead of being copied again every pass.
ALTER TABLE filing_queue ADD COLUMN attempts integer NOT NULL DEFAULT 0, ADD COLUMN retry_at timestamptz;

-- "Move photos into my library" for a photo still on its way to a library folder on another
-- drive: its originals go to the Trash once the library holds it (uploads/sourceTrash.ts).
CREATE TABLE deferred_source_trash (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  capture_id uuid NOT NULL REFERENCES captures_all(id) ON DELETE CASCADE,
  -- [{ path, expect }]: the source files and the sha256 the library received for each.
  members jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deferred_source_trash_capture ON deferred_source_trash (capture_id);
