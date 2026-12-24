-- Migration 240's new `domain` column has no planner statistics until autovacuum next analyzes
-- the table, which a library that rarely changes may not reach for months. Without them the
-- `captures` view's `domain = 'wildlife'` looks like it keeps 0.5% of rows and Stats plans badly.
ANALYZE captures_all (domain);
