-- Each picked album's Lightroom collection by its local id, so a renamed album renames its collection.
ALTER TABLE lightroom_catalogs ADD COLUMN album_collections jsonb NOT NULL DEFAULT '{}';
