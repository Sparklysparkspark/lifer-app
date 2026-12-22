-- Breeds on the Domestic Dog and Domestic Cat pages (docs/plans/domestic-animals-and-matching.md).
-- Breeds are not species: they live beside a photo, never in species or the life list.

-- Which breed lists the user turned on ('dog', 'cat'). Empty: nothing about breeds shows.
ALTER TABLE users ADD COLUMN breed_lists text[] NOT NULL DEFAULT '{}'
  CHECK (breed_lists <@ ARRAY['dog', 'cat']::text[]);

-- A photo's breed as the user set or confirmed it. Lifer's suggestions from the picture are worked
-- out when shown, never stored.
CREATE TABLE capture_breeds (
  capture_id uuid PRIMARY KEY REFERENCES captures_all(id) ON DELETE CASCADE,
  breed text NOT NULL CHECK (char_length(btrim(breed)) BETWEEN 1 AND 100),
  updated_at timestamptz NOT NULL DEFAULT now()
);
