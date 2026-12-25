-- A file Lightroom's publish service rendered from a photo and named as its version: an explicit
-- link, like a person's, that the grouping rules never revisit.
ALTER TABLE capture_versions DROP CONSTRAINT capture_versions_evidence_check;
ALTER TABLE capture_versions ADD CONSTRAINT capture_versions_evidence_check
  CHECK (evidence IN ('document_id', 'time_serial_suffix', 'suggested', 'manual', 'version_folder', 'lightroom_publish'));
