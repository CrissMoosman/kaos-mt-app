-- Week 8: members training on their own. Demo clips for exercises, a record
-- of every workout a member does (saved later if they were offline), the
-- coach's view of who trained, and members deleting their own account.

-- ---------------------------------------------------------------------------
-- Demo clips: short loops in Supabase Storage, one per exercise and one per
-- bodyweight version. Paths: <organization id>/<file>.
-- ---------------------------------------------------------------------------

alter table public.exercises add column clip_path text;
alter table public.exercise_alternatives add column clip_path text;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('exercise-clips', 'exercise-clips', false, 15 * 1024 * 1024,
        array['video/mp4', 'video/webm', 'video/quicktime', 'image/gif', 'image/webp'])
on conflict (id) do nothing;

-- The gym a clip belongs to, from the first folder of its path, or null.
create function public.clip_org(p_name text)
returns uuid
language sql immutable set search_path = ''
as $$
  select case when split_part(p_name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then split_part(p_name, '/', 1)::uuid end;
$$;

create policy "staff and signed-up members watch clips" on storage.objects
  for select to authenticated using (
    bucket_id = 'exercise-clips'
    and (public.has_role(public.clip_org(name), array['admin', 'coach'])
         or (public.has_role(public.clip_org(name), array['member']) and public.waiver_ok(public.clip_org(name))))
  );
create policy "staff upload clips" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'exercise-clips' and public.has_role(public.clip_org(name), array['admin', 'coach'])
  );
create policy "staff replace clips" on storage.objects
  for update to authenticated using (
    bucket_id = 'exercise-clips' and public.has_role(public.clip_org(name), array['admin', 'coach'])
  );
create policy "staff remove clips" on storage.objects
  for delete to authenticated using (
    bucket_id = 'exercise-clips' and public.has_role(public.clip_org(name), array['admin', 'coach'])
  );

-- Clips for the moves in one workout version, keyed by lower-cased exercise
-- name (kettlebell moves and their bodyweight versions). Names, not ids, so
-- pasted workouts and swapped moves find their clips too.
create function public.workout_clips(p_version_id uuid)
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
        and public.is_live_home_workout(v.workout_id))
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

-- ---------------------------------------------------------------------------
-- Workout history
-- ---------------------------------------------------------------------------

create table public.workout_completions (
  id uuid primary key default gen_random_uuid(),
  -- Made on the phone, so a completion saved twice (offline retries) is recorded once.
  client_id uuid not null,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  workout_version_id uuid references public.workout_versions (id) on delete set null,
  workout_id uuid references public.workouts (id) on delete set null,
  workout_name text not null,
  started_at timestamptz not null,
  finished_at timestamptz not null,
  -- Time spent working out, pauses left out.
  active_ms int not null check (active_ms >= 0),
  total_ms int not null check (total_ms >= 0),
  -- Finished to the end, rather than stopped early.
  completed boolean not null,
  no_kettlebell boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, client_id),
  check (finished_at >= started_at)
);
create index on public.workout_completions (organization_id, finished_at desc);
create index on public.workout_completions (user_id, finished_at desc);

alter table public.workout_completions enable row level security;
create policy "own history" on public.workout_completions
  for select to authenticated using (user_id = auth.uid());
create policy "staff see the gym's history" on public.workout_completions
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "delete own history" on public.workout_completions
  for delete to authenticated using (user_id = auth.uid());

-- Saves one finished (or stopped) home workout for the caller.
create function public.record_completion(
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
  -- Archived since the member started it offline is fine; class workouts aren't.
  if not found
     or not exists (select 1 from public.workouts w where w.id = v.workout_id and w.audience = 'home')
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

-- The coach's view: who trained since a date, newest first.
create function public.member_activity(p_org uuid, p_since timestamptz)
returns table (
  user_id uuid, full_name text, email text, workout_name text,
  finished_at timestamptz, active_ms int, completed boolean, no_kettlebell boolean
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.has_role(p_org, array['admin', 'coach']) then
    raise exception 'Only the gym''s staff can see member training' using errcode = '42501';
  end if;
  return query
  select c.user_id, p.full_name, p.email, c.workout_name, c.finished_at, c.active_ms, c.completed, c.no_kettlebell
    from public.workout_completions c
    left join public.profiles p on p.id = c.user_id
   where c.organization_id = p_org and c.finished_at >= p_since
   order by c.finished_at desc
   limit 2000;
end;
$$;

-- ---------------------------------------------------------------------------
-- Members delete their own account. History and profile go with it; signed
-- waivers stay, without the user id (see waivers_frozen). Staff accounts are
-- removed by an admin instead, so a gym never loses its last admin this way.
-- ---------------------------------------------------------------------------

create function public.delete_my_account()
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  if exists (select 1 from public.organization_members where user_id = auth.uid() and role <> 'member') then
    raise exception 'Staff accounts are removed by an admin' using errcode = '42501';
  end if;
  delete from auth.users where id = auth.uid();
  return true;
end;
$$;

revoke execute on function
  public.clip_org(text),
  public.workout_clips(uuid),
  public.record_completion(uuid, uuid, timestamptz, timestamptz, int, boolean, boolean),
  public.member_activity(uuid, timestamptz),
  public.delete_my_account()
from public, anon;
grant execute on function
  public.clip_org(text),
  public.workout_clips(uuid),
  public.record_completion(uuid, uuid, timestamptz, timestamptz, int, boolean, boolean),
  public.member_activity(uuid, timestamptz),
  public.delete_my_account()
to authenticated;
