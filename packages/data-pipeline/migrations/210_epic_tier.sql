-- Epic returns between Rare and Legendary. Stored tiers stay as they are: placing a species in
-- Epic needs its rate, so it happens when the tiers stage re-runs.
ALTER TABLE region_species DROP CONSTRAINT IF EXISTS region_species_local_tier_check;
ALTER TABLE sea_zone_species DROP CONSTRAINT IF EXISTS sea_zone_species_local_tier_check;
ALTER TABLE species_rarity DROP CONSTRAINT IF EXISTS species_rarity_tier_check;
ALTER TABLE user_tier_overrides DROP CONSTRAINT IF EXISTS user_tier_overrides_tier_check;

ALTER TABLE region_species ADD CONSTRAINT region_species_local_tier_check
  CHECK (local_tier IN ('common', 'occasional', 'uncommon', 'rare', 'epic', 'legendary'));
ALTER TABLE sea_zone_species ADD CONSTRAINT sea_zone_species_local_tier_check
  CHECK (local_tier IN ('common', 'occasional', 'uncommon', 'rare', 'epic', 'legendary'));
ALTER TABLE species_rarity ADD CONSTRAINT species_rarity_tier_check
  CHECK (tier IN ('common', 'occasional', 'uncommon', 'rare', 'epic', 'legendary', 'unrated'));
ALTER TABLE user_tier_overrides ADD CONSTRAINT user_tier_overrides_tier_check
  CHECK (tier IN ('common', 'occasional', 'uncommon', 'rare', 'epic', 'legendary'));
