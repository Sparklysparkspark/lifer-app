-- A trip started under a layout with event and trip branches: its photos outside Wildlife file by
-- that layout, not into the trip's own folder.
ALTER TABLE trips ADD COLUMN follows_layout boolean NOT NULL DEFAULT false;
