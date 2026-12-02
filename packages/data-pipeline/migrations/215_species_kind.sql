-- What a species row is: a real species, an iNaturalist hybrid, or a custom entry a person named
-- themselves. All three count like any species; kind drives the tag, keeps tiers and reference
-- suggestions off hybrids and custom entries, and lets a custom entry be renamed or merged.
ALTER TABLE species ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'species'
  CHECK (kind IN ('species', 'hybrid', 'custom'));
-- A custom entry belongs to the person who named it: nobody else's search lists it.
ALTER TABLE species ADD COLUMN IF NOT EXISTS owner_user_id uuid NULL REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE species ADD CONSTRAINT species_custom_has_owner CHECK ((kind = 'custom') = (owner_user_id IS NOT NULL));
-- Custom entries need a gbif_key of their own, kept clear of real keys (positive) and of the
-- synthetic -<iNat taxon id> ones Other Taxa use.
CREATE SEQUENCE IF NOT EXISTS species_custom_key_seq START 1;
CREATE INDEX IF NOT EXISTS species_owner_idx ON species (owner_user_id) WHERE owner_user_id IS NOT NULL;
