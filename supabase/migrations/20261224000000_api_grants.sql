-- Let the app's API roles reach the gym's tables.
--
-- Older Supabase projects (and the local stack) grant table access to anon,
-- authenticated and service_role automatically. Newer hosted projects don't,
-- so every query from the app came back empty there: a signed-in admin looked
-- like someone with no role at all.
--
-- Every table in public has row level security on, so these grants don't widen
-- what anyone can see or change: the policies still decide that. Only the
-- statements the app uses are granted (no TRUNCATE, which skips row security).

grant select, insert, update, delete on all tables in schema public
  to anon, authenticated, service_role;
grant usage, select on all sequences in schema public
  to anon, authenticated, service_role;

-- Tables and sequences added by later migrations get the same.
alter default privileges for role postgres in schema public
  grant select, insert, update, delete on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant usage, select on sequences to anon, authenticated, service_role;
