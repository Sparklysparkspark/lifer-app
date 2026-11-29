-- The photo a trip shows on a species' card, when the user picked one; otherwise the trip's best.
-- A pick stops counting once its photo leaves the trip or that species (checked when read), and
-- goes with the trip or the photo.
CREATE TABLE trip_species_covers (
  trip_id    uuid NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  species_id uuid NOT NULL REFERENCES species(id) ON DELETE CASCADE,
  photo_id   uuid NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  PRIMARY KEY (trip_id, species_id)
);
CREATE INDEX idx_trip_species_covers_photo ON trip_species_covers (photo_id);
