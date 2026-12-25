-- Finding vehicle photos already in the library: what the scan read from each General photo's
-- stored picture vector, so a later scan reads only photos that are new or got a new vector.
-- Nothing moves on its own; the user confirms in Review.
CREATE TABLE vehicle_scan_results (
  capture_id uuid PRIMARY KEY REFERENCES captures_all(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  embedding_computed_at timestamptz NOT NULL,
  -- Null: not a vehicle.
  kind text CHECK (kind IN ('car', 'aircraft', 'boat', 'train')),
  share real,
  -- "Not vehicles" in Review: not offered again.
  dismissed boolean NOT NULL DEFAULT false
);
CREATE INDEX vehicle_scan_results_found ON vehicle_scan_results (user_id) WHERE kind IS NOT NULL AND NOT dismissed;

-- A scan asked for and not finished yet carries on after a restart.
CREATE TABLE vehicle_scans (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
