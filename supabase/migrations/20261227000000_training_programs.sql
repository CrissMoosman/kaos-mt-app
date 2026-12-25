-- Training programs: a coach plans a block of weeks (four by default) from
-- the gym's workouts. Each day of the program can have a workout, a short note
-- ("Rest", "Run 3 miles"), or both.
--
-- Days are numbered from 0 (the start date) to weeks * 7 - 1, so moving the
-- start date moves the whole plan with it. A program and its days are saved
-- together by save_training_program.

create table public.training_programs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (length(name) between 1 and 60 and name = trim(name)),
  description text not null default '' check (length(description) <= 500),
  starts_on date not null,
  weeks smallint not null default 4 check (weeks between 1 and 12),
  ends_on date generated always as (starts_on + (weeks * 7 - 1)) stored,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id)
);
create index training_programs_dates on public.training_programs (organization_id, starts_on);

create table public.training_program_days (
  program_id uuid not null,
  organization_id uuid not null,
  day smallint not null check (day between 0 and 83),
  workout_id uuid,
  note text not null default '' check (length(note) <= 80),
  primary key (program_id, day),
  foreign key (program_id, organization_id)
    references public.training_programs (id, organization_id) on delete cascade,
  foreign key (workout_id, organization_id)
    references public.workouts (id, organization_id) on delete set null (workout_id)
);
create index training_program_days_workout on public.training_program_days (workout_id);

alter table public.training_programs enable row level security;
alter table public.training_program_days enable row level security;

create policy "staff see programs" on public.training_programs
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff add programs" on public.training_programs
  for insert to authenticated with check (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff edit programs" on public.training_programs
  for update to authenticated
  using (public.has_role(organization_id, array['admin', 'coach']))
  with check (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff delete programs" on public.training_programs
  for delete to authenticated using (public.has_role(organization_id, array['admin', 'coach']));

create policy "staff see program days" on public.training_program_days
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff add program days" on public.training_program_days
  for insert to authenticated with check (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff edit program days" on public.training_program_days
  for update to authenticated
  using (public.has_role(organization_id, array['admin', 'coach']))
  with check (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff delete program days" on public.training_program_days
  for delete to authenticated using (public.has_role(organization_id, array['admin', 'coach']));

-- Saves a program and its whole schedule in one go: creates it when p_id is
-- null, otherwise replaces it. p_days is a list of {day, workout_id, note};
-- days with neither a workout nor a note are left out. Runs as the caller, so
-- the policies above still apply. Returns the program's id.
create function public.save_training_program(
  p_org uuid,
  p_id uuid,
  p_name text,
  p_description text,
  p_starts_on date,
  p_weeks int,
  p_days jsonb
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

  return v_id;
end;
$$;

revoke execute on function public.save_training_program(uuid, uuid, text, text, date, int, jsonb) from public, anon;
grant execute on function public.save_training_program(uuid, uuid, text, text, date, int, jsonb) to authenticated;

grant select, insert, update, delete on public.training_programs, public.training_program_days
  to authenticated, service_role;
