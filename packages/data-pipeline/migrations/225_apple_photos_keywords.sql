-- The keywords Lifer added to each Apple Photos item, so the next send replaces them when a photo's
-- species changes, and never touches keywords the person added themselves. Keyed by the Photos item.
CREATE TABLE apple_photos_keywords (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  photos_id text NOT NULL,
  keywords text[] NOT NULL,
  PRIMARY KEY (user_id, photos_id)
);
