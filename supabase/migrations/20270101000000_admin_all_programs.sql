-- Admins follow every program.
--
-- In member view ("My program") an admin sees all of the gym's running and
-- upcoming programs, without being ticked on each one, and can log the class
-- workouts in them. Nothing is stored per program, so new programs show up
-- for admins on their own and saving a program's member list can't take an
-- admin off it.

-- True when the caller is an admin and the workout is on a day of one of the
-- gym's programs.
create function public.in_any_program_as_admin(p_workout_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
      from public.training_program_days d
     where d.workout_id = p_workout_id
       and public.has_role(d.organization_id, array['admin'])
  );
$$;

-- Same as before, but admins may also log any program's workout.
create or replace function public.record_completion(
  p_client_id uuid,
  p_version_id uuid,
  p_started_at timestamptz,
  p_finished_at timestamptz,
  p_active_ms int,
  p_completed boolean,
  p_no_kettlebell boolean
)
returns public.workout_completions
language plpgsql security definer set search_path = ''
as $$
declare
  v public.workout_versions;
  c public.workout_completions;
begin
  select * into v from public.workout_versions where id = p_version_id;
  if not found
     or not (
       exists (select 1 from public.workouts w where w.id = v.workout_id and w.audience = 'home')
       or exists (
         select 1 from public.training_program_members pm
           join public.training_program_days d on d.program_id = pm.program_id
          where pm.user_id = auth.uid() and d.workout_id = v.workout_id)
       or public.in_any_program_as_admin(v.workout_id)
     )
     or not (public.has_role(v.organization_id, array['admin', 'coach'])
             or (public.has_role(v.organization_id, array['member']) and public.waiver_ok(v.organization_id))) then
    raise exception 'Workout not found' using errcode = '42501';
  end if;
  if p_client_id is null or p_started_at is null or p_finished_at is null or p_active_ms is null
     or p_finished_at < p_started_at
     or p_finished_at > now() + interval '10 minutes'
     or p_started_at < now() - interval '60 days'
     or p_active_ms < 0
     or p_active_ms > extract(epoch from (p_finished_at - p_started_at)) * 1000 + 60000 then
    raise exception 'That workout record doesn''t add up' using errcode = '22023';
  end if;

  insert into public.workout_completions (
    client_id, organization_id, user_id, workout_version_id, workout_id, workout_name,
    started_at, finished_at, active_ms, total_ms, completed, no_kettlebell
  ) values (
    p_client_id, v.organization_id, auth.uid(), v.id, v.workout_id, coalesce(v.data ->> 'name', 'Workout'),
    p_started_at, p_finished_at, p_active_ms, v.total_ms, coalesce(p_completed, false), coalesce(p_no_kettlebell, false)
  )
  on conflict (user_id, client_id) do nothing
  returning * into c;
  if c.id is null then
    select * into c from public.workout_completions where user_id = auth.uid() and client_id = p_client_id;
  end if;
  return c;
end;
$$;

-- Same as before, but an admin gets every running and upcoming program.
create or replace function public.my_programs(p_org uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tz text;
  v_today date;
  v_ids uuid[];
  v_admin boolean := public.has_role(p_org, array['admin']);
begin
  if not (public.has_role(p_org, array['admin', 'coach'])
          or (public.has_role(p_org, array['member']) and public.waiver_ok(p_org))) then
    raise exception 'Accept the waiver to open the workouts' using errcode = '42501';
  end if;
  v_tz := coalesce(
    (select tz.name from public.organizations o
       join pg_catalog.pg_timezone_names tz on tz.name = o.settings ->> 'timezone'
      where o.id = p_org),
    'America/Denver');
  v_today := (now() at time zone v_tz)::date;

  select coalesce(array_agg(p.id), '{}') into v_ids
    from public.training_programs p
   where p.organization_id = p_org and p.ends_on >= v_today
     and (v_admin or exists (
       select 1 from public.training_program_members pm
        where pm.program_id = p.id and pm.user_id = auth.uid()));

  return jsonb_build_object(
    'today', v_today,
    'programs', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'name', p.name, 'description', p.description,
               'starts_on', p.starts_on, 'ends_on', p.ends_on, 'weeks', p.weeks,
               'days', coalesce((
                 select jsonb_agg(jsonb_build_object(
                          'day', d.day, 'note', d.note, 'workout_id', d.workout_id,
                          'workout_name', w.name,
                          'version_id', case when w.archived_at is null then v.id end)
                        order by d.day)
                   from public.training_program_days d
                   left join public.workouts w on w.id = d.workout_id
                   left join public.workout_versions v on v.workout_id = w.id and v.version = w.current_version
                  where d.program_id = p.id), '[]'::jsonb))
             order by p.starts_on, p.name)
        from public.training_programs p
       where p.id = any (v_ids)), '[]'::jsonb),
    'versions', coalesce((
      select jsonb_agg(to_jsonb(v))
        from public.workout_versions v
        join public.workouts w on w.id = v.workout_id and v.version = w.current_version
       where w.archived_at is null
         and w.id in (select d.workout_id from public.training_program_days d where d.program_id = any (v_ids))), '[]'::jsonb),
    'completions', coalesce((
      select jsonb_agg(jsonb_build_object('workout_id', c.workout_id, 'on', (c.finished_at at time zone v_tz)::date)
                       order by c.finished_at)
        from public.workout_completions c
       where c.user_id = auth.uid() and c.organization_id = p_org and c.completed
         and (c.finished_at at time zone v_tz)::date >= coalesce(
               (select min(p.starts_on) from public.training_programs p where p.id = any (v_ids)), v_today)
         and c.workout_id in (select d.workout_id from public.training_program_days d where d.program_id = any (v_ids))), '[]'::jsonb)
  );
end;
$$;

revoke execute on function public.in_any_program_as_admin(uuid) from public, anon;
grant execute on function public.in_any_program_as_admin(uuid) to authenticated;
