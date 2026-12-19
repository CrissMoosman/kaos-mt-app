-- Exercise library, bodyweight alternatives, and the home-workout publish rule.

create table public.exercises (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  category text,
  equipment text[] not null default '{}',
  notes text,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Exercises are archived, never deleted: past workouts keep their copies of the name.
  archived_at timestamptz
);
create unique index exercises_name_per_gym on public.exercises (organization_id, lower(trim(name)));

-- The bodyweight version of an exercise, for members training at home without
-- a kettlebell. Required for every kettlebell move in a home workout.
create table public.exercise_alternatives (
  exercise_id uuid not null references public.exercises (id) on delete cascade,
  kind text not null default 'bodyweight' check (kind in ('bodyweight')),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  notes text,
  updated_at timestamptz not null default now(),
  primary key (exercise_id, kind)
);

alter table public.exercises enable row level security;
alter table public.exercise_alternatives enable row level security;

create policy "staff see exercises" on public.exercises
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff add exercises" on public.exercises
  for insert to authenticated
  with check (public.has_role(organization_id, array['admin', 'coach']) and created_by = auth.uid());
create policy "staff edit exercises" on public.exercises
  for update to authenticated
  using (public.has_role(organization_id, array['admin', 'coach']))
  with check (public.has_role(organization_id, array['admin', 'coach']));
-- No delete policy: archive instead.

create policy "staff see alternatives" on public.exercise_alternatives
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff write alternatives" on public.exercise_alternatives
  for all to authenticated
  using (public.has_role(organization_id, array['admin', 'coach']))
  with check (
    public.has_role(organization_id, array['admin', 'coach'])
    and exists (select 1 from public.exercises e where e.id = exercise_id and e.organization_id = exercise_alternatives.organization_id)
  );

create function public.touch_updated_at()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger exercises_touch before update on public.exercises
  for each row execute function public.touch_updated_at();
create trigger exercise_alternatives_touch before update on public.exercise_alternatives
  for each row execute function public.touch_updated_at();

-- Kettlebell moves without a bodyweight version, named in a workout's JSON.
create function public.missing_bodyweight(p_data jsonb)
returns text[]
language sql immutable set search_path = ''
as $$
  select coalesce(array_agg(distinct e ->> 'name'), '{}')
  from jsonb_array_elements(coalesce(p_data -> 'blocks', '[]'::jsonb)) b,
       jsonb_array_elements(coalesce(b -> 'exercises', '[]'::jsonb)) e
  where coalesce(b ->> 'type', '') <> 'rest'
    and (
      exists (select 1 from jsonb_array_elements_text(coalesce(e -> 'equipment', '[]'::jsonb)) x where x ~* 'kettle\s*bell')
      or (e ->> 'name') ~* '(kettle\s*bell|\mkb\M)'
    )
    and coalesce(trim(e ->> 'bodyweightAlternative'), '') = '';
$$;

-- Same as before, plus: a home workout can't be published while a kettlebell
-- move lacks its bodyweight version.
create or replace function public.publish_workout(p_workout_id uuid, p_data jsonb, p_totals jsonb)
returns public.workout_versions
language plpgsql security definer set search_path = ''
as $$
declare
  w public.workouts;
  v public.workout_versions;
  missing text[];
begin
  select * into w from public.workouts where id = p_workout_id for update;
  if not found or not public.has_role(w.organization_id, array['admin', 'coach']) then
    raise exception 'Workout not found' using errcode = '42501';
  end if;
  if jsonb_typeof(p_data -> 'blocks') <> 'array' or jsonb_array_length(p_data -> 'blocks') = 0 then
    raise exception 'A workout needs at least one block' using errcode = '22023';
  end if;
  if w.audience = 'home' then
    missing := public.missing_bodyweight(p_data);
    if cardinality(missing) > 0 then
      raise exception 'Add a bodyweight version of % before publishing this home workout',
        array_to_string(missing, ', ') using errcode = '22023';
    end if;
  end if;

  insert into public.workout_versions (
    workout_id, organization_id, version, data,
    total_ms, work_ms, rest_ms, work_intervals, equipment, published_by
  ) values (
    w.id, w.organization_id, coalesce(w.current_version, 0) + 1, p_data,
    (p_totals ->> 'totalMs')::int, (p_totals ->> 'workMs')::int, (p_totals ->> 'restMs')::int,
    (p_totals ->> 'workIntervals')::int,
    coalesce(array(select jsonb_array_elements_text(p_totals -> 'equipment')), '{}'),
    auth.uid()
  ) returning * into v;

  update public.workouts
     set draft = p_data, name = coalesce(p_data ->> 'name', name), current_version = v.version
   where id = w.id;
  return v;
end;
$$;

revoke execute on function public.missing_bodyweight(jsonb) from public, anon;
grant execute on function public.missing_bodyweight(jsonb) to authenticated;
