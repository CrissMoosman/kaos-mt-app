-- Saved blocks a coach reuses. A template is copied into a workout when
-- added, so changing or archiving it never changes a workout.

create table public.block_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  -- One engine Block, without its id.
  block jsonb not null check (jsonb_typeof(block) = 'object'),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);
create index on public.block_templates (organization_id, created_at desc);

alter table public.block_templates enable row level security;

create policy "staff see templates" on public.block_templates
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff save templates" on public.block_templates
  for insert to authenticated
  with check (public.has_role(organization_id, array['admin', 'coach']) and created_by = auth.uid());
create policy "staff edit templates" on public.block_templates
  for update to authenticated
  using (public.has_role(organization_id, array['admin', 'coach']))
  with check (public.has_role(organization_id, array['admin', 'coach']));
-- No delete policy: archive instead.

-- Version history for the builder: who published each version.
create function public.workout_history(p_workout_id uuid)
returns table (
  id uuid,
  version int,
  published_at timestamptz,
  published_by_email text,
  total_ms int,
  work_intervals int
)
language sql stable security definer set search_path = ''
as $$
  select v.id, v.version, v.published_at, p.email, v.total_ms, v.work_intervals
  from public.workout_versions v
  left join public.profiles p on p.id = v.published_by
  where v.workout_id = p_workout_id
    and public.has_role(v.organization_id, array['admin', 'coach'])
  order by v.version desc;
$$;

revoke execute on function public.workout_history(uuid) from public, anon;
grant execute on function public.workout_history(uuid) to authenticated;
