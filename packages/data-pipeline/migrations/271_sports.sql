-- Sports: seasons, events, teams, players and rosters. A Sports event is a trip of kind 'event'
-- (243) with a row here for what a trip can't hold. Teams and players reach photos as facet tags
-- (Team|Lions, Player|Sam Lee); these tables add the number, roster and season. Each is tracked
-- for sync like saved_spots (168): a version, push bookkeeping and a tombstone on delete.
CREATE TABLE seasons (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sport             text NOT NULL CHECK (char_length(sport) BETWEEN 1 AND 500),
  name              text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 500),
  starts_on         date,
  ends_on           date,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  pushed_at         timestamptz,
  remote_updated_at timestamptz
);
CREATE UNIQUE INDEX seasons_user_sport_name_idx ON seasons (user_id, sport, lower(name));
CREATE INDEX seasons_user_updated_idx ON seasons (user_id, updated_at, id);

CREATE TABLE sports_events (
  trip_id           uuid PRIMARY KEY REFERENCES trips(id) ON DELETE CASCADE,
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sport             text NOT NULL CHECK (char_length(sport) BETWEEN 1 AND 500),
  season_id         uuid REFERENCES seasons(id) ON DELETE SET NULL,
  -- For events entered ahead of any photos (a schedule); with photos the span is theirs.
  starts_at         timestamptz,
  ends_at           timestamptz,
  venue             text CHECK (char_length(venue) BETWEEN 1 AND 500),
  lat               numeric CHECK (lat BETWEEN -90 AND 90),
  lon               numeric CHECK (lon BETWEEN -180 AND 180),
  score             text CHECK (char_length(score) BETWEEN 1 AND 500),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  pushed_at         timestamptz,
  remote_updated_at timestamptz
);
CREATE INDEX sports_events_user_updated_idx ON sports_events (user_id, updated_at, trip_id);
CREATE INDEX sports_events_season_idx ON sports_events (season_id);

CREATE TABLE teams (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sport             text NOT NULL CHECK (char_length(sport) BETWEEN 1 AND 500),
  name              text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 500),
  short_name        text CHECK (char_length(short_name) BETWEEN 1 AND 500),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  pushed_at         timestamptz,
  remote_updated_at timestamptz
);
CREATE INDEX teams_user_updated_idx ON teams (user_id, updated_at, id);

CREATE TABLE players (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name              text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 500),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  pushed_at         timestamptz,
  remote_updated_at timestamptz
);
CREATE INDEX players_user_updated_idx ON players (user_id, updated_at, id);

-- A player's place on a team, per season, so team and number can change between seasons.
CREATE TABLE roster (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  team_id           uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  player_id         uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  season_id         uuid REFERENCES seasons(id) ON DELETE CASCADE,
  number            text CHECK (char_length(number) BETWEEN 1 AND 500),
  position          text CHECK (char_length(position) BETWEEN 1 AND 500),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  pushed_at         timestamptz,
  remote_updated_at timestamptz
);
CREATE UNIQUE INDEX roster_team_player_season_idx
  ON roster (team_id, player_id, COALESCE(season_id, '00000000-0000-0000-0000-000000000000'));
CREATE INDEX roster_player_idx ON roster (player_id);
CREATE INDEX roster_user_updated_idx ON roster (user_id, updated_at, id);

CREATE TABLE event_teams (
  trip_id           uuid NOT NULL REFERENCES sports_events(trip_id) ON DELETE CASCADE,
  team_id           uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  side              text CHECK (side IN ('home', 'away')),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  pushed_at         timestamptz,
  remote_updated_at timestamptz,
  PRIMARY KEY (trip_id, team_id)
);
CREATE INDEX event_teams_team_idx ON event_teams (team_id);
CREATE INDEX event_teams_user_updated_idx ON event_teams (user_id, updated_at, trip_id);

CREATE TRIGGER seasons_updated_at BEFORE UPDATE ON seasons
  FOR EACH ROW EXECUTE FUNCTION sync_touch_updated_at();
CREATE TRIGGER sports_events_updated_at BEFORE UPDATE ON sports_events
  FOR EACH ROW EXECUTE FUNCTION sync_touch_updated_at();
CREATE TRIGGER teams_updated_at BEFORE UPDATE ON teams
  FOR EACH ROW EXECUTE FUNCTION sync_touch_updated_at();
CREATE TRIGGER players_updated_at BEFORE UPDATE ON players
  FOR EACH ROW EXECUTE FUNCTION sync_touch_updated_at();
CREATE TRIGGER roster_updated_at BEFORE UPDATE ON roster
  FOR EACH ROW EXECUTE FUNCTION sync_touch_updated_at();
CREATE TRIGGER event_teams_updated_at BEFORE UPDATE ON event_teams
  FOR EACH ROW EXECUTE FUNCTION sync_touch_updated_at();

-- A Sports row only on the same account's trip of kind 'event'.
CREATE FUNCTION sports_events_need_event() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM trips WHERE id = NEW.trip_id AND user_id = NEW.user_id AND kind = 'event') THEN
    RAISE EXCEPTION 'A Sports event needs a trip of kind event' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER sports_events_need_event BEFORE INSERT OR UPDATE OF trip_id, user_id ON sports_events
  FOR EACH ROW EXECUTE FUNCTION sports_events_need_event();

CREATE FUNCTION trips_keep_sports_event() RETURNS trigger AS $$
BEGIN
  IF NEW.kind <> 'event' AND EXISTS (SELECT 1 FROM sports_events WHERE trip_id = OLD.id) THEN
    RAISE EXCEPTION 'A Sports event stays a trip of kind event' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER trips_keep_sports_event BEFORE UPDATE OF kind ON trips
  FOR EACH ROW WHEN (OLD.kind = 'event' AND NEW.kind IS DISTINCT FROM 'event')
  EXECUTE FUNCTION trips_keep_sports_event();

ALTER TABLE sync_tombstones DROP CONSTRAINT sync_tombstones_kind_check;
ALTER TABLE sync_tombstones ADD CONSTRAINT sync_tombstones_kind_check CHECK (kind IN
  ('capture', 'user_species', 'album', 'trip', 'album_capture', 'album_exclusion', 'species_split_kept',
   'saved_spot', 'species_list', 'smart_tag_hidden',
   'season', 'sports_event', 'team', 'player', 'roster', 'event_team'));

-- One tombstone function for all six; the kind is the trigger's argument. An event is its trip's
-- id; an event's team is "trip id:team id".
CREATE FUNCTION sports_tombstone() RETURNS trigger AS $$
BEGIN
  IF current_setting('lifer.sync_apply', true) = 'on' THEN
    RETURN NULL;
  END IF;
  INSERT INTO sync_tombstones (user_id, kind, ref, base)
    SELECT (r->>'user_id')::uuid, TG_ARGV[0],
           CASE TG_ARGV[0]
             WHEN 'sports_event' THEN r->>'trip_id'
             WHEN 'event_team' THEN (r->>'trip_id') || ':' || (r->>'team_id')
             ELSE r->>'id'
           END,
           (r->>'remote_updated_at')::timestamptz
      FROM (SELECT to_jsonb(g) AS r FROM gone g) x;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER seasons_tombstone AFTER DELETE ON seasons
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION sports_tombstone('season');
CREATE TRIGGER sports_events_tombstone AFTER DELETE ON sports_events
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION sports_tombstone('sports_event');
CREATE TRIGGER teams_tombstone AFTER DELETE ON teams
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION sports_tombstone('team');
CREATE TRIGGER players_tombstone AFTER DELETE ON players
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION sports_tombstone('player');
CREATE TRIGGER roster_tombstone AFTER DELETE ON roster
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION sports_tombstone('roster');
CREATE TRIGGER event_teams_tombstone AFTER DELETE ON event_teams
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION sports_tombstone('event_team');
