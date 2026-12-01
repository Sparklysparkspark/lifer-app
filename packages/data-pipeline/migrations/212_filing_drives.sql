-- Filing rules take several drives (filled in turn, or each file copied to every one), files whose
-- drive isn't connected wait in a queue, and copies on other drives are tracked.
UPDATE users SET filing_rules = (
  SELECT jsonb_object_agg(kind, (rule - 'volumeId') || jsonb_build_object(
    'volumeIds', CASE WHEN rule->>'volumeId' IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(rule->>'volumeId') END,
    'multiDrive', 'fill',
    'keepFreeGb', 20))
  FROM jsonb_each(filing_rules) AS r(kind, rule)
);
ALTER TABLE users ALTER COLUMN filing_rules SET DEFAULT
  '{"edit":{"layout":["group","species"],"topFolder":null,"subfolder":true,"volumeIds":[],"multiDrive":"fill","keepFreeGb":20,"folder":null}}';

-- A file waiting to move onto a drive (or a folder) that wasn't connected, or a copy still owed
-- to a "copy to every drive" drive. Done rows are deleted.
CREATE TABLE filing_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  original_id uuid NOT NULL REFERENCES originals(id) ON DELETE CASCADE,
  volume_id uuid REFERENCES storage_volumes(id) ON DELETE CASCADE,
  -- An absolute folder on this computer, for a rule without a drive.
  folder text,
  action text NOT NULL CHECK (action IN ('move', 'copy')),
  filing_kind text NOT NULL,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((volume_id IS NULL) <> (folder IS NULL))
);
CREATE UNIQUE INDEX filing_queue_one_per_target ON filing_queue (original_id, COALESCE(volume_id::text, folder));
CREATE INDEX filing_queue_user ON filing_queue (user_id);

-- Copies of an original on other drives ("copy to every drive"). The original row keeps one
-- location; these are the rest.
CREATE TABLE original_copies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  original_id uuid NOT NULL REFERENCES originals(id) ON DELETE CASCADE,
  volume_id uuid NOT NULL REFERENCES storage_volumes(id) ON DELETE CASCADE,
  volume_relative_path text NOT NULL,
  content_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (original_id, volume_id)
);
