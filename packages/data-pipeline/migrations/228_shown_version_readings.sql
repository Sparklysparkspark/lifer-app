-- Showing another version of a photo used to leave what was read from the old one (the search and
-- matching vectors, the animal count) on the capture. Both sides of every shown version are dropped
-- here, and the startup catch-up reads just those photos again. A hidden one waits until it's shown.
CREATE TEMP TABLE shown_versions ON COMMIT DROP AS
  SELECT capture_id FROM capture_versions WHERE state = 'linked' AND displayed
  UNION
  SELECT group_capture_id FROM capture_versions WHERE state = 'linked' AND displayed;
DELETE FROM capture_embeddings WHERE capture_id IN (SELECT capture_id FROM shown_versions);
DELETE FROM id_model_capture_embeddings WHERE capture_id IN (SELECT capture_id FROM shown_versions);
UPDATE captures_all SET subject_count = NULL WHERE id IN (SELECT capture_id FROM shown_versions);
