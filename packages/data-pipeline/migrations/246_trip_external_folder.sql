-- A trip made for a folder the user already keeps (the layout matcher): Lifer writes no record
-- file into it, since it never created that folder.
ALTER TABLE trips ADD COLUMN external_folder boolean NOT NULL DEFAULT false;
