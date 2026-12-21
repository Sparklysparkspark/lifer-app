-- Why a photo staged for an app's import couldn't be brought in (a read or filing error), shown
-- on Review so it never sits unnoticed.
ALTER TABLE set_aside_files ADD COLUMN error text;
