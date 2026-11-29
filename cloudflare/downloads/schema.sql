-- D1 database for worker.js. Counts per day, release, file and country; nothing about a person.
CREATE TABLE IF NOT EXISTS downloads (
  day       TEXT NOT NULL,
  tag       TEXT NOT NULL,
  file      TEXT NOT NULL,
  country   TEXT NOT NULL,
  downloads INTEGER NOT NULL,
  -- People downloading this file for the first time today (by the daily hash below).
  uniques   INTEGER NOT NULL,
  PRIMARY KEY (day, tag, file, country)
);

-- Today's only: both tables are emptied of earlier days when a new day's salt is made.
CREATE TABLE IF NOT EXISTS salts (
  day  TEXT PRIMARY KEY,
  salt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS visitors (
  day     TEXT NOT NULL,
  file    TEXT NOT NULL,
  visitor TEXT NOT NULL,
  PRIMARY KEY (day, file, visitor)
);
