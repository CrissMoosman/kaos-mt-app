-- KAOSMT core schema: gyms, people, rooms, TVs, workouts and live sessions.
-- Row-level security is on for every table. Writes that need checks across
-- tables (publishing, pairing, session commands) go through functions.

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  -- allow_bootstrap: the first signed-in person may claim admin. Cleared when used.
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text,
  email text,
  created_at timestamptz not null default now()
);

create table public.organization_members (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('admin', 'coach', 'member', 'display')),
  status text not null default 'active' check (status in ('active', 'paused', 'removed')),
  gymdesk_member_id text,
  created_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);
create index on public.organization_members (user_id);

create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now()
);
create index on public.rooms (organization_id);

create table public.displays (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  room_id uuid not null references public.rooms (id) on delete cascade,
  user_id uuid not null unique references auth.users (id) on delete cascade,
  name text not null,
  paired_by uuid references auth.users (id) on delete set null,
  paired_at timestamptz not null default now()
);
create index on public.displays (room_id);

-- Codes a TV shows while it waits to be paired. Only reachable through functions.
create table public.display_codes (
  code text primary key,
  user_id uuid not null unique references auth.users (id) on delete cascade,
  expires_at timestamptz not null default now() + interval '15 minutes'
);

create table public.workouts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null,
  audience text not null default 'class' check (audience in ('class', 'home')),
  draft jsonb not null,
  current_version int,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);
create index on public.workouts (organization_id, updated_at desc);

create table public.workout_versions (
  id uuid primary key default gen_random_uuid(),
  workout_id uuid not null references public.workouts (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  version int not null,
  data jsonb not null,
  total_ms int not null,
  work_ms int not null,
  rest_ms int not null,
  work_intervals int not null,
  equipment text[] not null default '{}',
  published_by uuid references auth.users (id) on delete set null,
  published_at timestamptz not null default now(),
  unique (workout_id, version)
);

create table public.sessions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  room_id uuid not null references public.rooms (id) on delete cascade,
  workout_version_id uuid not null references public.workout_versions (id),
  -- The engine's SessionState, written only by session_command.
  state jsonb not null,
  seq int not null default 0,
  status text not null default 'lobby' check (status in ('lobby', 'running', 'paused', 'ended')),
  coach_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One live session per room.
create unique index sessions_one_open_per_room on public.sessions (room_id) where status <> 'ended';

create table public.session_events (
  id bigint generated always as identity primary key,
  session_id uuid not null references public.sessions (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  seq int not null,
  type text not null,
  args jsonb not null default '{}'::jsonb,
  sender uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index on public.session_events (session_id, seq);

-- ---------------------------------------------------------------------------
-- Helpers used by policies. SECURITY DEFINER so policies don't recurse.
-- ---------------------------------------------------------------------------

create function public.has_role(org uuid, roles text[])
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.organization_members m
    where m.organization_id = org
      and m.user_id = auth.uid()
      and m.status = 'active'
      and m.role = any (roles)
  );
$$;

-- The room of the calling TV, or null.
create function public.my_display_room()
returns uuid
language sql stable security definer set search_path = ''
as $$
  select d.room_id from public.displays d where d.user_id = auth.uid();
$$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.organizations enable row level security;
alter table public.profiles enable row level security;
alter table public.organization_members enable row level security;
alter table public.rooms enable row level security;
alter table public.displays enable row level security;
alter table public.display_codes enable row level security;
alter table public.workouts enable row level security;
alter table public.workout_versions enable row level security;
alter table public.sessions enable row level security;
alter table public.session_events enable row level security;

create policy "members see their gym" on public.organizations
  for select to authenticated using (public.has_role(id, array['admin', 'coach', 'member', 'display']));
create policy "admins edit their gym" on public.organizations
  for update to authenticated using (public.has_role(id, array['admin']));

create policy "own profile" on public.profiles
  for select to authenticated using (id = auth.uid());
create policy "staff see gym profiles" on public.profiles
  for select to authenticated using (
    exists (
      select 1 from public.organization_members m
      where m.user_id = profiles.id and public.has_role(m.organization_id, array['admin', 'coach'])
    )
  );
create policy "edit own profile" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy "own memberships" on public.organization_members
  for select to authenticated using (user_id = auth.uid());
create policy "staff see members" on public.organization_members
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "admins manage members" on public.organization_members
  for all to authenticated
  using (public.has_role(organization_id, array['admin']))
  with check (public.has_role(organization_id, array['admin']));

create policy "staff see rooms" on public.rooms
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "tv sees its room" on public.rooms
  for select to authenticated using (id = public.my_display_room());
create policy "admins manage rooms" on public.rooms
  for all to authenticated
  using (public.has_role(organization_id, array['admin']))
  with check (public.has_role(organization_id, array['admin']));

create policy "staff see displays" on public.displays
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "tv sees itself" on public.displays
  for select to authenticated using (user_id = auth.uid());
create policy "admins rename displays" on public.displays
  for update to authenticated
  using (public.has_role(organization_id, array['admin']))
  with check (public.has_role(organization_id, array['admin']));
-- No insert or delete policy: pairing and revoking go through functions.
-- display_codes has no policies at all.

create policy "staff see workouts" on public.workouts
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff create workouts" on public.workouts
  for insert to authenticated
  with check (public.has_role(organization_id, array['admin', 'coach']) and created_by = auth.uid());
create policy "staff edit workouts" on public.workouts
  for update to authenticated
  using (public.has_role(organization_id, array['admin', 'coach']))
  with check (public.has_role(organization_id, array['admin', 'coach']));

create policy "staff see versions" on public.workout_versions
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "members see home versions" on public.workout_versions
  for select to authenticated using (
    public.has_role(organization_id, array['member'])
    and exists (select 1 from public.workouts w where w.id = workout_id and w.audience = 'home' and w.archived_at is null)
  );
create policy "tv sees the version it runs" on public.workout_versions
  for select to authenticated using (
    exists (
      select 1 from public.sessions s
      where s.workout_version_id = workout_versions.id and s.room_id = public.my_display_room()
    )
  );
-- No insert, update or delete policy: versions come only from publish_workout and never change.

create policy "staff see sessions" on public.sessions
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "tv sees its room's sessions" on public.sessions
  for select to authenticated using (room_id = public.my_display_room());
-- Sessions are written only by load_session and session_command.

create policy "staff see events" on public.session_events
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

-- Every real (not anonymous) sign-up gets a profile.
create function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if coalesce(new.is_anonymous, false) = false then
    insert into public.profiles (id, email) values (new.id, new.email) on conflict (id) do nothing;
  end if;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Only admins archive workouts; updated_at stays current.
create function public.workouts_before_update()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.archived_at is distinct from old.archived_at
     and not public.has_role(old.organization_id, array['admin']) then
    raise exception 'Only an admin can archive or restore a workout' using errcode = '42501';
  end if;
  if new.organization_id <> old.organization_id or new.created_by is distinct from old.created_by then
    raise exception 'A workout cannot move between gyms or change its author' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger workouts_before_update
  before update on public.workouts
  for each row execute function public.workouts_before_update();

-- ---------------------------------------------------------------------------
-- Functions the app calls
-- ---------------------------------------------------------------------------

-- Server time in epoch ms, so every screen counts down on the same clock.
create function public.server_now()
returns bigint
language sql volatile
as $$ select (extract(epoch from clock_timestamp()) * 1000)::bigint; $$;

-- The first person to sign in to a new gym becomes its admin.
create function public.claim_first_admin(p_org uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_is_anon boolean;
begin
  select coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) into v_is_anon;
  if auth.uid() is null or v_is_anon then
    raise exception 'Sign in with email first' using errcode = '42501';
  end if;

  update public.organizations
     set settings = settings - 'allow_bootstrap'
   where id = p_org and (settings ->> 'allow_bootstrap')::boolean is true;
  if not found then
    return false;
  end if;

  insert into public.organization_members (organization_id, user_id, role)
  values (p_org, auth.uid(), 'admin')
  on conflict (organization_id, user_id) do update set role = 'admin', status = 'active';
  return true;
end;
$$;

-- Gyms open to bootstrap, for the sign-in screen. Names only.
create function public.bootstrap_gyms()
returns table (id uuid, name text)
language sql stable security definer set search_path = ''
as $$
  select o.id, o.name from public.organizations o where (o.settings ->> 'allow_bootstrap')::boolean is true;
$$;

-- Saves the draft and publishes it as the next version, in one step.
create function public.publish_workout(p_workout_id uuid, p_data jsonb, p_totals jsonb)
returns public.workout_versions
language plpgsql security definer set search_path = ''
as $$
declare
  w public.workouts;
  v public.workout_versions;
begin
  select * into w from public.workouts where id = p_workout_id for update;
  if not found or not public.has_role(w.organization_id, array['admin', 'coach']) then
    raise exception 'Workout not found' using errcode = '42501';
  end if;
  if jsonb_typeof(p_data -> 'blocks') <> 'array' or jsonb_array_length(p_data -> 'blocks') = 0 then
    raise exception 'A workout needs at least one block' using errcode = '22023';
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

-- Puts a published workout on a room's TV, in the lobby. Ends whatever was there.
create function public.load_session(p_room_id uuid, p_version_id uuid)
returns public.sessions
language plpgsql security definer set search_path = ''
as $$
declare
  r public.rooms;
  v public.workout_versions;
  s public.sessions;
  old record;
begin
  select * into r from public.rooms where id = p_room_id;
  if not found or not public.has_role(r.organization_id, array['admin', 'coach']) then
    raise exception 'Room not found' using errcode = '42501';
  end if;
  select * into v from public.workout_versions where id = p_version_id and organization_id = r.organization_id;
  if not found then
    raise exception 'Workout version not found' using errcode = '42501';
  end if;

  for old in
    update public.sessions
       set status = 'ended',
           state = jsonb_set(state, '{status}', '"ended"'),
           seq = seq + 1,
           updated_at = now()
     where room_id = r.id and status <> 'ended'
     returning id, organization_id, seq
  loop
    insert into public.session_events (session_id, organization_id, seq, type, sender)
    values (old.id, old.organization_id, old.seq, 'replaced', auth.uid());
  end loop;

  insert into public.sessions (organization_id, room_id, workout_version_id, state, seq, status, coach_id)
  values (
    r.organization_id, r.id, v.id,
    jsonb_build_object(
      'status', 'lobby', 'startedAt', null, 'pausedAt', null, 'pausedTotalMs', 0,
      'offsetMs', 0, 'extensions', '{}'::jsonb, 'muted', false, 'seq', 0
    ),
    0, 'lobby', auth.uid()
  ) returning * into s;

  insert into public.session_events (session_id, organization_id, seq, type, sender)
  values (s.id, s.organization_id, 0, 'load', auth.uid());
  return s;
end;
$$;

-- Applies one command to a live session. The caller runs the timer engine
-- (packages/engine) to compute the new state; this function checks who is
-- calling, rejects a stale seq so two taps never skip twice, stores the state
-- and logs the command, all in one transaction.
create function public.session_command(
  p_session_id uuid,
  p_type text,
  p_args jsonb,
  p_expected_seq int,
  p_state jsonb
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s public.sessions;
  v_status text;
begin
  select * into s from public.sessions where id = p_session_id for update;
  if not found then
    raise exception 'Session not found' using errcode = '42501';
  end if;
  -- coalesce: for anyone who isn't a TV, my_display_room() is null, and
  -- "not (false or null)" is null, which would skip this check.
  if not coalesce(
    public.has_role(s.organization_id, array['admin', 'coach'])
    or s.room_id = public.my_display_room(),
    false
  ) then
    raise exception 'Session not found' using errcode = '42501';
  end if;

  if p_type not in ('start', 'pause', 'resume', 'next', 'previous', 'restartBlock', 'extend', 'insertRest', 'mute', 'end') then
    return jsonb_build_object('ok', false, 'reason', 'invalid', 'session', to_jsonb(s));
  end if;
  if s.status = 'ended' then
    return jsonb_build_object('ok', false, 'reason', 'ended', 'session', to_jsonb(s));
  end if;
  if s.seq <> p_expected_seq then
    return jsonb_build_object('ok', false, 'reason', 'stale', 'session', to_jsonb(s));
  end if;

  v_status := p_state ->> 'status';
  if v_status is null or v_status not in ('lobby', 'running', 'paused', 'ended')
     or (p_state ->> 'seq')::int is distinct from p_expected_seq + 1 then
    return jsonb_build_object('ok', false, 'reason', 'invalid', 'session', to_jsonb(s));
  end if;

  update public.sessions
     set state = p_state, seq = p_expected_seq + 1, status = v_status, updated_at = now()
   where id = s.id
   returning * into s;

  insert into public.session_events (session_id, organization_id, seq, type, args, sender)
  values (s.id, s.organization_id, s.seq, p_type, coalesce(p_args, '{}'::jsonb), auth.uid());

  return jsonb_build_object('ok', true, 'session', to_jsonb(s));
end;
$$;

-- A TV asks what it is: paired to a room, or still waiting with a code.
create function public.display_status()
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  d record;
  v_code text;
begin
  if auth.uid() is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;

  select dp.id, dp.name, dp.room_id, r.name as room_name, o.name as gym_name
    into d
    from public.displays dp
    join public.rooms r on r.id = dp.room_id
    join public.organizations o on o.id = dp.organization_id
   where dp.user_id = auth.uid();
  if found then
    return jsonb_build_object(
      'paired', true, 'displayId', d.id, 'displayName', d.name,
      'roomId', d.room_id, 'roomName', d.room_name, 'gymName', d.gym_name
    );
  end if;

  select code into v_code from public.display_codes where user_id = auth.uid() and expires_at > now();
  if v_code is null then
    delete from public.display_codes where user_id = auth.uid() or expires_at <= now();
    loop
      v_code := lpad((floor(random() * 1000000))::int::text, 6, '0');
      begin
        insert into public.display_codes (code, user_id) values (v_code, auth.uid());
        exit;
      exception when unique_violation then
        -- Code taken; try another.
      end;
    end loop;
  end if;
  return jsonb_build_object('paired', false, 'code', v_code);
end;
$$;

-- An admin pairs the TV showing this code to a room.
create function public.pair_display(p_code text, p_room_id uuid, p_name text)
returns public.displays
language plpgsql security definer set search_path = ''
as $$
declare
  r public.rooms;
  c public.display_codes;
  d public.displays;
begin
  select * into r from public.rooms where id = p_room_id;
  if not found or not public.has_role(r.organization_id, array['admin']) then
    raise exception 'Only an admin can pair a TV' using errcode = '42501';
  end if;

  delete from public.display_codes
   where code = regexp_replace(p_code, '\D', '', 'g') and expires_at > now()
   returning * into c;
  if not found then
    raise exception 'That code is wrong or has expired. Check the TV and try again.' using errcode = '22023';
  end if;

  insert into public.displays (organization_id, room_id, user_id, name, paired_by)
  values (r.organization_id, r.id, c.user_id, coalesce(nullif(trim(p_name), ''), 'TV'), auth.uid())
  on conflict (user_id) do update set room_id = excluded.room_id, organization_id = excluded.organization_id,
    name = excluded.name, paired_by = excluded.paired_by, paired_at = now()
  returning * into d;

  insert into public.organization_members (organization_id, user_id, role)
  values (r.organization_id, c.user_id, 'display')
  on conflict (organization_id, user_id) do update set role = 'display', status = 'active';
  return d;
end;
$$;

-- An admin removes a TV. It goes back to showing a pairing code.
create function public.revoke_display(p_display_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  d public.displays;
begin
  select * into d from public.displays where id = p_display_id;
  if not found or not public.has_role(d.organization_id, array['admin']) then
    raise exception 'Only an admin can remove a TV' using errcode = '42501';
  end if;
  delete from public.displays where id = d.id;
  delete from public.organization_members
   where organization_id = d.organization_id and user_id = d.user_id and role = 'display';
end;
$$;

-- Functions are callable only by signed-in users (TVs sign in anonymously).
revoke execute on all functions in schema public from public, anon;
grant execute on function
  public.server_now(),
  public.claim_first_admin(uuid),
  public.bootstrap_gyms(),
  public.publish_workout(uuid, jsonb, jsonb),
  public.load_session(uuid, uuid),
  public.session_command(uuid, text, jsonb, int, jsonb),
  public.display_status(),
  public.pair_display(text, uuid, text),
  public.revoke_display(uuid),
  public.has_role(uuid, text[]),
  public.my_display_room()
to authenticated;
grant execute on function public.server_now(), public.bootstrap_gyms() to anon;

-- Screens follow sessions live.
alter publication supabase_realtime add table public.sessions;
