-- Immich photos a sync couldn't name a species for, listed with the other photos waiting for one.
-- The original stays in Immich, so the row's path is only a label and the asset id finds the file.
ALTER TABLE set_aside_files ADD COLUMN immich_asset_id text;
CREATE INDEX set_aside_files_immich ON set_aside_files (user_id, immich_asset_id) WHERE immich_asset_id IS NOT NULL;
