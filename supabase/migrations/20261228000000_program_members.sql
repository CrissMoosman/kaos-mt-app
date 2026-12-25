-- Members follow training programs their coaches assign to them.
--
-- A coach picks which members follow each program. Those members see the
-- program in the member app ("My program") and can open, play and log every
-- workout in it, class workouts included, not just home ones.

create table public.training_program_members (
  program_id uuid not null,
  organization_id uuid not null,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (program_id, user_id),
  foreign key (program_id, organization_id)
    references public.training_programs (id, organization_id) on delete cascade,
  -- Leaving the gym takes them off its programs.
  foreign key (organization_id, user_id)
    references public.organization_members (organization_id, user_id) on delete cascade
);
create index training_program_members_user on public.training_program_members (user_id);

alter table public.training_program_members enable row level security;

create policy "staff see program members" on public.training_program_members
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "members see their own programs" on public.training_program_members
  for select to authenticated using (user_id = auth.uid());
create policy "staff assign programs" on public.training_program_members
  for insert to authenticated with check (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff unassign programs" on public.training_program_members
  for delete to authenticated using (public.has_role(organization_id, array['admin', 'coach']));

grant select, insert, delete on public.training_program_members to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- What a member may open: home workouts, plus anything in their programs
-- ---------------------------------------------------------------------------

-- True when the workout (not archived) is on a day of a program assigned to
-- the caller. SECURITY DEFINER because members can't read programs directly.
create function public.in_my_program(p_workout_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
      from public.training_program_members pm
      join public.training_program_days d on d.program_id = pm.program_id
      join public.workouts w on w.id = d.workout_id
     where pm.user_id = auth.uid() and d.workout_id = p_workout_id and w.archived_at is null
  );
$$;

drop policy "members see home versions" on public.workout_versions;
create policy "members see home versions" on public.workout_versions
  for select to authenticated using (
    public.has_role(organization_id, array['member'])
    and public.waiver_ok(organization_id)
    and (public.is_live_home_workout(workout_id) or public.in_my_program(workout_id))
  );

-- Same as before, but members also get the clips for their program's workouts.
create or replace function public.workout_clips(p_version_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v public.workout_versions;
begin
  select * into v from public.workout_versions where id = p_version_id;
  if not found or not (
    public.has_role(v.organization_id, array['admin', 'coach'])
    or (public.has_role(v.organization_id, array['member']) and public.waiver_ok(v.organization_id)
        and (public.is_live_home_workout(v.workout_id) or public.in_my_program(v.workout_id)))
  ) then
    raise exception 'Workout not found' using errcode = '42501';
  end if;

  return coalesce((
    with names as (
      select distinct lower(trim(x)) as n
        from jsonb_array_elements(coalesce(v.data -> 'blocks', '[]'::jsonb)) b,
             jsonb_array_elements(coalesce(b -> 'exercises', '[]'::jsonb)) e,
             lateral (values (e ->> 'name'), (e ->> 'bodyweightAlternative')) as t(x)
       where coalesce(trim(x), '') <> ''
    ), clips as (
      select lower(trim(ex.name)) as n, ex.clip_path as p
        from public.exercises ex
       where ex.organization_id = v.organization_id and ex.clip_path is not null
      union all
      select lower(trim(a.name)), a.clip_path
        from public.exercise_alternatives a
       where a.organization_id = v.organization_id and a.clip_path is not null
    )
    select jsonb_object_agg(names.n, c.p)
      from names
      join lateral (select p from clips where clips.n = names.n limit 1) c on true
  ), '{}'::jsonb);
end;
$$;

-- Same as before, but a class workout counts when it's in one of the
-- caller's programs (archived since they started it offline is still fine).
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

-- ---------------------------------------------------------------------------
-- Saving a program, now with who follows it
-- ---------------------------------------------------------------------------

drop function public.save_training_program(uuid, uuid, text, text, date, int, jsonb);

-- As before; p_members, when given, replaces who follows the program (people
-- who aren't members of the gym are left out). Null leaves it alone.
create function public.save_training_program(
  p_org uuid,
  p_id uuid,
  p_name text,
  p_description text,
  p_starts_on date,
  p_weeks int,
  p_days jsonb,
  p_members uuid[] default null
)
returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not public.has_role(p_org, array['admin', 'coach']) then
    raise exception 'Only coaches can plan programs' using errcode = '42501';
  end if;
  if p_days is not null and jsonb_typeof(p_days) <> 'array' then
    raise exception 'Days must be a list' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_days, '[]'::jsonb)) d
     where (d ->> 'day')::int not between 0 and p_weeks * 7 - 1
  ) then
    raise exception 'A day falls outside the program' using errcode = '23514';
  end if;

  if p_id is null then
    insert into public.training_programs (organization_id, name, description, starts_on, weeks)
    values (p_org, trim(p_name), trim(coalesce(p_description, '')), p_starts_on, p_weeks)
    returning id into v_id;
  else
    update public.training_programs
       set name = trim(p_name),
           description = trim(coalesce(p_description, '')),
           starts_on = p_starts_on,
           weeks = p_weeks,
           updated_at = now()
     where id = p_id and organization_id = p_org
    returning id into v_id;
    if v_id is null then
      raise exception 'That program no longer exists' using errcode = 'P0002';
    end if;
    delete from public.training_program_days where program_id = v_id;
  end if;

  insert into public.training_program_days (program_id, organization_id, day, workout_id, note)
  select v_id, p_org, (d ->> 'day')::smallint, nullif(d ->> 'workout_id', '')::uuid, trim(coalesce(d ->> 'note', ''))
    from jsonb_array_elements(coalesce(p_days, '[]'::jsonb)) d
   where nullif(d ->> 'workout_id', '') is not null or trim(coalesce(d ->> 'note', '')) <> '';

  if p_members is not null then
    delete from public.training_program_members
     where program_id = v_id and not (user_id = any (p_members));
    insert into public.training_program_members (program_id, organization_id, user_id)
    select v_id, p_org, om.user_id
      from public.organization_members om
     where om.organization_id = p_org and om.role = 'member' and om.user_id = any (p_members)
    on conflict do nothing;
  end if;

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- The member's view
-- ---------------------------------------------------------------------------

-- The caller's running and upcoming programs, the published versions of the
-- workouts in them, and which of those workouts they finished during them
-- (as the gym's dates), so the app can tick days off. Same rule as the home
-- library: staff, or members who accepted the waiver.
create function public.my_programs(p_org uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tz text;
  v_today date;
  v_ids uuid[];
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
    join public.training_program_members pm on pm.program_id = p.id and pm.user_id = auth.uid()
   where p.organization_id = p_org and p.ends_on >= v_today;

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

revoke execute on function
  public.in_my_program(uuid),
  public.save_training_program(uuid, uuid, text, text, date, int, jsonb, uuid[]),
  public.my_programs(uuid)
from public, anon;
grant execute on function
  public.in_my_program(uuid),
  public.save_training_program(uuid, uuid, text, text, date, int, jsonb, uuid[]),
  public.my_programs(uuid)
to authenticated;
