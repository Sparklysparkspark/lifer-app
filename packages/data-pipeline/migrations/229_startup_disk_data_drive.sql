-- On macOS, a folder under /Users was taken for a drive of its own ("Data", mounted at
-- /System/Volumes/Data) and added to Library locations by the filing check. That drive never
-- shows as connected, so its files read as unplugged though they're right there, and their
-- drive-relative paths were cut against the wrong mount. Their saved paths are the real ones:
-- the files go back to those, and the drive is removed.
UPDATE originals o SET volume_id = NULL, volume_relative_path = NULL
  FROM storage_volumes v
  WHERE o.volume_id = v.id AND v.kind = 'drive' AND v.last_known_mount_path = '/System/Volumes/Data';
UPDATE set_aside_files f SET volume_id = NULL, volume_relative_path = NULL
  FROM storage_volumes v
  WHERE f.volume_id = v.id AND v.kind = 'drive' AND v.last_known_mount_path = '/System/Volumes/Data';
UPDATE storage_volumes SET removed_at = now(), is_default = false
  WHERE kind = 'drive' AND last_known_mount_path = '/System/Volumes/Data' AND removed_at IS NULL;
