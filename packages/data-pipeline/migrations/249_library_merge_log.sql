-- Every decision a library merge made (merge/mergeLibrary.ts): rows it added, photos it found
-- already here, rows it changed with their values before, rows it couldn't bring and why. The
-- merge's summary and review read it, and Undo reverses it. One merge per source library.
CREATE TABLE library_merge_log (
  id         bigserial PRIMARY KEY,
  merge_id   text NOT NULL,
  table_name text NOT NULL,
  action     text NOT NULL CHECK (action IN ('added', 'matched', 'updated', 'kept-both', 'dropped', 'secret-dropped')),
  -- The row's key here, and the source's key for it when that differs.
  row_key    jsonb NULL,
  source_key jsonb NULL,
  -- An updated row as it was before the merge first changed it.
  before     jsonb NULL,
  detail     jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- A rerun records nothing twice, and an updated row keeps its first "before".
CREATE UNIQUE INDEX library_merge_log_once
  ON library_merge_log (merge_id, table_name, action, row_key, source_key) NULLS NOT DISTINCT;
