-- "Add as General photos" is a batch too: its mode, so only batches the user started as General
-- resume after a restart. Null is an "Import anyway".
ALTER TABLE set_aside_import_batches ADD COLUMN mode text NULL CHECK (mode IN ('general'));
