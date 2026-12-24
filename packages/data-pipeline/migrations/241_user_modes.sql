-- The modes each person has on (packages/shared/src/modes.ts). Existing and new accounts get
-- Wildlife, so Lifer behaves as before.
ALTER TABLE users ADD COLUMN modes text[] NOT NULL DEFAULT '{wildlife}'
  CHECK (modes <@ ARRAY['wildlife', 'vehicles', 'general', 'sports']::text[] AND cardinality(modes) >= 1);
