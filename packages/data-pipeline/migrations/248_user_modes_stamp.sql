-- When the person last chose their modes. Null means never chosen (every existing account), which
-- sync treats as older than any choice.
ALTER TABLE users ADD COLUMN modes_changed_at timestamptz NULL;
