-- The gym's abbreviations, e.g. SDHP = Sumo deadlift high pull.
--
-- Coaches keep one list for the gym. When a workout is pasted or saved, the
-- meanings of the terms it uses are copied into the workout itself (its
-- `glossary`), so the TV and members' phones need no access to this table,
-- and changing a meaning here never changes a published version.

create table public.workout_abbreviations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  term text not null check (length(trim(term)) between 1 and 20 and term = trim(term) and position('=' in term) = 0),
  meaning text not null check (length(trim(meaning)) between 1 and 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index workout_abbreviations_term on public.workout_abbreviations (organization_id, lower(term));

alter table public.workout_abbreviations enable row level security;

create policy "staff see abbreviations" on public.workout_abbreviations
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff add abbreviations" on public.workout_abbreviations
  for insert to authenticated with check (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff edit abbreviations" on public.workout_abbreviations
  for update to authenticated
  using (public.has_role(organization_id, array['admin', 'coach']))
  with check (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff remove abbreviations" on public.workout_abbreviations
  for delete to authenticated using (public.has_role(organization_id, array['admin', 'coach']));

create function public.workout_abbreviations_touch()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
create trigger workout_abbreviations_touch
  before update on public.workout_abbreviations
  for each row execute function public.workout_abbreviations_touch();

grant select, insert, update, delete on public.workout_abbreviations to authenticated, service_role;
