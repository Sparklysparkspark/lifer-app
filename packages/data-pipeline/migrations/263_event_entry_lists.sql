-- An event's entry list: who drives each car number, for typed codes such as =46=.
-- Owned through the event (trips.user_id); deleting the event deletes its list.
CREATE TABLE event_entries (
  trip_id uuid NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  number  text NOT NULL CHECK (char_length(number) BETWEEN 1 AND 12),
  player  text NULL CHECK (char_length(player) <= 200),
  team    text NULL CHECK (char_length(team) <= 200),
  car     text NULL CHECK (char_length(car) <= 200),
  class   text NULL CHECK (char_length(class) <= 200),
  PRIMARY KEY (trip_id, number)
);
