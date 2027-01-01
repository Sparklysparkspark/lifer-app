-- Photos the user kept under their species after Check for strays flagged them, so a later check
-- doesn't flag them again. Keyed on the species: filed under another one, the photo is checked afresh.
-- Per install and not synced.
CREATE TABLE stray_dismissals (
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  capture_id   uuid NOT NULL REFERENCES captures_all(id) ON DELETE CASCADE,
  species_id   uuid NOT NULL REFERENCES species(id) ON DELETE CASCADE,
  dismissed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (capture_id, species_id)
);
