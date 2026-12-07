-- Set when iNaturalist refuses the saved sign-in (revoked or expired), so Settings and the
-- iNaturalist page can ask for a fresh sign-in. Signing in again clears it.
ALTER TABLE user_inaturalist_accounts ADD COLUMN sign_in_lost_at timestamptz NULL;
