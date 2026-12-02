-- A video cover plays a short loop: the stretch the person chose, in seconds into the video.
-- Synced with the card crop; the loop is cut to that crop. Cards always play it silent; with
-- cover_clip_sound the loop keeps its audio for the species page's speaker button.
ALTER TABLE user_species
  ADD COLUMN cover_clip_start numeric NULL CHECK (cover_clip_start >= 0),
  ADD COLUMN cover_clip_end numeric NULL,
  ADD COLUMN cover_clip_sound boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT user_species_cover_clip_range CHECK (cover_clip_end > cover_clip_start);

-- The loop this hub last rendered for a mark (files under APP_DATA_DIR/cover-clip, named by key).
-- Kept apart from user_species so a finished render never counts as an edit to sync.
CREATE TABLE cover_clip_renders (
  user_id uuid NOT NULL,
  species_id uuid NOT NULL,
  key text NOT NULL,
  PRIMARY KEY (user_id, species_id),
  FOREIGN KEY (user_id, species_id) REFERENCES user_species (user_id, species_id)
    ON DELETE CASCADE ON UPDATE CASCADE
);
