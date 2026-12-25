-- "Add as Vehicles" is a batch too, beside "Add as General photos". Null stays "Import anyway".
ALTER TABLE set_aside_import_batches DROP CONSTRAINT set_aside_import_batches_mode_check;
ALTER TABLE set_aside_import_batches ADD CONSTRAINT set_aside_import_batches_mode_check
  CHECK (mode IN ('general', 'vehicles'));
