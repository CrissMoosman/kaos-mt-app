-- Flags workouts whose saved draft differs from the version members get.
--
-- "Save draft" keeps edits on the workout without publishing them, so the
-- coach screens (which show the draft) and members (who get the published
-- version) can disagree. Coach screens read this to mark those workouts.
--
-- A PostgREST computed column: select it as `unpublished_changes` alongside
-- the workout's own columns. False for a workout that was never published.
-- SECURITY INVOKER, so it only sees versions the caller can read anyway.

create function public.unpublished_changes(w public.workouts)
returns boolean
language sql stable security invoker set search_path = ''
as $$
  select w.current_version is not null
     and exists (
       select 1 from public.workout_versions v
        where v.workout_id = w.id and v.version = w.current_version
          and (v.data - 'id') is distinct from (w.draft - 'id')
     );
$$;

revoke execute on function public.unpublished_changes(public.workouts) from public, anon;
grant execute on function public.unpublished_changes(public.workouts) to authenticated, service_role;
