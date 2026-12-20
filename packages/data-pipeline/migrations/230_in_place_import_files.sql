-- A queued folder's own files to import, when only some of them were chosen (a Lightroom
-- collection, a folder without its subfolders). Null imports the whole folder.
ALTER TABLE in_place_imports ADD COLUMN files text[];
