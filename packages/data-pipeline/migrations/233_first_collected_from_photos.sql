-- First-seen dates once stayed put when their photo was trashed, hidden, moved to another species
-- or given a date. Each collected species takes its earliest photo day (recordings aside), as the
-- app now keeps it; a species with no dated photo keeps its date.
UPDATE user_species us
SET first_collected = f.first
FROM (
  SELECT c.user_id, e.species_id,
         min(c.taken_at + make_interval(mins => COALESCE(c.taken_at_offset_minutes, 0)))::date AS first
  FROM captures c
  CROSS JOIN LATERAL (
    SELECT c.species_id UNION SELECT cs.species_id FROM capture_species cs WHERE cs.capture_id = c.id
  ) e
  WHERE c.taken_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM photos p WHERE p.id = c.current_photo_id AND p.kind = 'audio')
  GROUP BY c.user_id, e.species_id
) f
WHERE us.user_id = f.user_id AND us.species_id = f.species_id AND us.state = 'collected'
  AND us.first_collected IS DISTINCT FROM f.first;
