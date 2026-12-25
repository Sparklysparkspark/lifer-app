-- Keep in step, Lifer to Lightroom: a page that would take many keywords off, held until the person
-- chooses in Lifer: { at, since (the plugin's cursor), removals, approved }.
ALTER TABLE lightroom_catalogs ADD COLUMN feed_paused jsonb NULL;
