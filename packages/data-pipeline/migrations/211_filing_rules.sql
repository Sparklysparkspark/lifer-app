-- One filing rule per kind of file (packages/shared/src/folderLayout.ts FilingRules) replaces the
-- single folder layout. Today's layout becomes the edits rule, which every other kind follows until
-- it gets its own, so nothing is filed differently.
ALTER TABLE users ADD COLUMN filing_rules jsonb NOT NULL
  DEFAULT '{"edit":{"layout":["group","species"],"topFolder":null,"subfolder":true,"volumeId":null,"folder":null}}';
UPDATE users SET filing_rules = jsonb_build_object('edit', jsonb_build_object(
  'layout', to_jsonb(folder_layout), 'topFolder', null, 'subfolder', true, 'volumeId', null, 'folder', null));
ALTER TABLE users DROP COLUMN folder_layout;
