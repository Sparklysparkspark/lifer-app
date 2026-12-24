-- General, Vehicles and Sports each keep their own filing rules, keyed by mode. Wildlife keeps
-- reading users.filing_rules, so nothing a Lifer user set moves.
ALTER TABLE users ADD COLUMN mode_filing_rules jsonb NOT NULL DEFAULT '{}';

-- A trip is a trip or an event ("Christmas 2012"); filing picks a folder branch by it.
ALTER TABLE trips ADD COLUMN kind text NOT NULL DEFAULT 'trip' CHECK (kind IN ('trip', 'event'));
