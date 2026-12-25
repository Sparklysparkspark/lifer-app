-- Vehicles mode (docs/plans/vehicles-mode.md): the kinds a person shows, the preset behind the
-- default grouping, and the vehicle catalog. Whether the mode is on lives in `users.modes`.
ALTER TABLE users ADD COLUMN vehicle_kinds text[] NOT NULL DEFAULT '{car,aircraft,boat,train}'
  CHECK (vehicle_kinds <@ ARRAY['car', 'aircraft', 'boat', 'train']::text[]);
ALTER TABLE users ADD COLUMN vehicle_preset text NOT NULL DEFAULT 'spotter'
  CHECK (vehicle_preset IN ('spotter', 'motorsport', 'carShow', 'planeSpotter', 'shipSpotter', 'trainSpotter', 'video'));

CREATE INDEX captures_all_vehicles ON captures_all (user_id) WHERE domain = 'vehicles';

-- The catalog: make > model, manufacturer or builder > family > variant, or a type root. Entries
-- with an owner are the user's own, at any level.
CREATE TABLE vehicle_subjects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('car', 'aircraft', 'boat', 'train')),
  parent_id uuid REFERENCES vehicle_subjects(id) ON DELETE CASCADE,
  level text NOT NULL CHECK (level IN ('make', 'model', 'manufacturer', 'family', 'variant', 'type')),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  -- Codes and other names a folder or keyword may use (E46, B738, VW).
  synonyms text[] NOT NULL DEFAULT '{}',
  source text NOT NULL DEFAULT 'lifer',
  owner_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX vehicle_subjects_unique
  ON vehicle_subjects (kind, parent_id, lower(name), owner_user_id) NULLS NOT DISTINCT;
CREATE INDEX vehicle_subjects_parent ON vehicle_subjects (parent_id);

-- What a photo shows: suggested (with where from and how sure), confirmed, or rejected so the
-- same suggestion doesn't come back. Several per photo (a grid, a formation). `app` is a culling
-- app's Make|/Model| tags.
CREATE TABLE capture_vehicle_subjects (
  capture_id uuid NOT NULL REFERENCES captures_all(id) ON DELETE CASCADE,
  subject_id uuid NOT NULL REFERENCES vehicle_subjects(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('suggested', 'confirmed', 'rejected')),
  source text NOT NULL CHECK (source IN ('folder', 'keyword', 'picture', 'user', 'app')),
  confidence real CHECK (confidence BETWEEN 0 AND 1),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (capture_id, subject_id)
);
CREATE INDEX capture_vehicle_subjects_subject ON capture_vehicle_subjects (subject_id);
