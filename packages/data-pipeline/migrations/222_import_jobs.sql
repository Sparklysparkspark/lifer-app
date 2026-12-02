-- Imports running in the background (an Import page folder, a library import, a watched folder's
-- run), kept so a reload or a restart finds each as it was: running ones carry on, paused ones
-- stay paused. A folder's files and their checks are kept too, for its review list to rebuild.
CREATE TABLE import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('folder', 'library', 'watched')),
  paths text[] NOT NULL,
  state text NOT NULL CHECK (state IN ('scanning', 'running', 'paused', 'offline', 'done', 'failed')),
  -- What restarts it: a folder's region and whether its new files are checked at once, or a
  -- library import's options. Null when something else restarts it (setup's kept folders).
  params jsonb,
  -- Whether a folder's files are all listed (import_job_files); until then a restart lists again.
  scanned boolean NOT NULL DEFAULT false,
  found integer NOT NULL DEFAULT 0,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX import_jobs_user ON import_jobs (user_id, created_at);

-- Bumped on each change to a file's row, so the page asks only for what changed.
CREATE SEQUENCE import_job_file_version;

CREATE TABLE import_job_files (
  job_id uuid NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
  idx integer NOT NULL,
  path text NOT NULL,
  name text NOT NULL,
  size bigint NOT NULL,
  mtime_ms float8 NOT NULL,
  fingerprint text,
  status text NOT NULL CHECK (status IN ('new', 'imported', 'skipped')),
  match jsonb,
  edited boolean NOT NULL DEFAULT false,
  -- Checked by the job: new files, unless the page picks first.
  wanted boolean NOT NULL,
  quick jsonb,
  result jsonb,
  version bigint NOT NULL DEFAULT nextval('import_job_file_version'),
  PRIMARY KEY (job_id, idx)
);
CREATE INDEX import_job_files_version ON import_job_files (job_id, version);
