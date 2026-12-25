-- The .xmp sidecars a folder destination wrote beside a copy (folder-relative path to SHA-1), so a
-- metadata change can refresh them and a retire can take them along, only while their bytes are Lifer's.
ALTER TABLE publish_ledger ADD COLUMN sidecars jsonb NOT NULL DEFAULT '{}';
