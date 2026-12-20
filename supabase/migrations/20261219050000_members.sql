-- Week 7: members. GymDesk owns sign-up and billing; the app keeps a copy of
-- GymDesk's member list (the roster), lets anyone on it with an active plan
-- sign in with the same email, and makes them accept the gym's waiver before
-- any home workout opens.

-- ---------------------------------------------------------------------------
-- Roster: GymDesk's members, as last synced
-- ---------------------------------------------------------------------------

create table public.gymdesk_roster (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  gymdesk_member_id text not null check (length(trim(gymdesk_member_id)) > 0),
  email text not null check (email = lower(trim(email)) and email like '%@%'),
  full_name text,
  plan text,
  -- Active and paid in GymDesk, on a plan that includes remote training.
  active boolean not null,
  synced_at timestamptz not null default now(),
  primary key (organization_id, gymdesk_member_id)
);
create index on public.gymdesk_roster (organization_id, email);

alter table public.gymdesk_roster enable row level security;
create policy "staff see the roster" on public.gymdesk_roster
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));

-- ---------------------------------------------------------------------------
-- Waivers and acceptances. Neither is ever edited or deleted.
-- ---------------------------------------------------------------------------

create table public.waivers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  version int not null check (version > 0),
  title text not null check (length(trim(title)) > 0),
  body text not null check (length(trim(body)) > 0),
  published_by uuid references auth.users (id) on delete set null,
  published_at timestamptz not null default now(),
  unique (organization_id, version)
);

create table public.waiver_acceptances (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  waiver_id uuid not null references public.waivers (id) on delete cascade,
  waiver_version int not null,
  -- Set to null if the account is deleted; the record itself stays.
  user_id uuid references auth.users (id) on delete set null,
  email text,
  typed_name text not null check (length(trim(typed_name)) >= 2),
  device text,
  accepted_at timestamptz not null default now(),
  unique (waiver_id, user_id)
);
create index on public.waiver_acceptances (user_id);

-- Only two changes are allowed: the gym itself being deleted, and an
-- acceptance losing its user_id when that account is deleted.
create function public.waivers_frozen()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if not exists (select 1 from public.organizations where id = old.organization_id) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'UPDATE' and tg_table_name = 'waiver_acceptances' then
    if (to_jsonb(new) ->> 'user_id') is null and (to_jsonb(old) ->> 'user_id') is not null
       and (to_jsonb(new) - 'user_id') = (to_jsonb(old) - 'user_id') then
      return new;
    end if;
  end if;
  raise exception '% records can''t be edited or deleted', tg_table_name using errcode = '42501';
end;
$$;

create trigger waivers_frozen before update or delete on public.waivers
  for each row execute function public.waivers_frozen();
create trigger waiver_acceptances_frozen before update or delete on public.waiver_acceptances
  for each row execute function public.waivers_frozen();

alter table public.waivers enable row level security;
alter table public.waiver_acceptances enable row level security;

create policy "gym members read waivers" on public.waivers
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach', 'member']));
create policy "own acceptances" on public.waiver_acceptances
  for select to authenticated using (user_id = auth.uid());
create policy "admins see acceptances" on public.waiver_acceptances
  for select to authenticated using (public.has_role(organization_id, array['admin']));

-- The gym's newest waiver, or null.
create function public.current_waiver_id(p_org uuid)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select id from public.waivers where organization_id = p_org order by version desc limit 1;
$$;

-- True when the caller has accepted the gym's newest waiver. False when the
-- gym hasn't published one: members wait until it has.
create function public.waiver_ok(p_org uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.waiver_acceptances a
    where a.user_id = auth.uid() and a.waiver_id = public.current_waiver_id(p_org)
  );
$$;

-- True for a home workout that isn't archived. SECURITY DEFINER because
-- members can't read the workouts table (drafts) itself.
create function public.is_live_home_workout(p_workout_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.workouts w where w.id = p_workout_id and w.audience = 'home' and w.archived_at is null);
$$;

-- Members see home workouts only once they've accepted the current waiver.
drop policy "members see home versions" on public.workout_versions;
create policy "members see home versions" on public.workout_versions
  for select to authenticated using (
    public.has_role(organization_id, array['member'])
    and public.waiver_ok(organization_id)
    and public.is_live_home_workout(workout_id)
  );

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

-- Applies a GymDesk member list. p_members: [{id, email, name?, plan?, active}].
-- With p_full, anyone missing from the list counts as no longer active.
-- Members inactive in GymDesk lose access ('removed'); back to active, they get
-- it back. A coach's manual pause ('paused') is left alone. Staff rows are
-- never touched. Callable by the server (service role) or the gym's staff.
create function public.apply_gymdesk_roster(p_org uuid, p_members jsonb, p_full boolean default true)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_plans text[];
  v_received int;
  v_removed int;
  v_restored int;
begin
  if coalesce(auth.role(), '') <> 'service_role' and not public.has_role(p_org, array['admin', 'coach']) then
    raise exception 'Only the gym''s staff can sync members' using errcode = '42501';
  end if;
  if jsonb_typeof(p_members) is distinct from 'array' then
    raise exception 'Expected a list of members' using errcode = '22023';
  end if;

  -- Optional: only these GymDesk plans include remote training.
  select array(select lower(trim(x)) from jsonb_array_elements_text(coalesce(o.settings -> 'gymdesk_remote_plans', '[]'::jsonb)) x)
    into v_plans
    from public.organizations o where o.id = p_org;
  if not found then
    raise exception 'Gym not found' using errcode = '22023';
  end if;

  drop table if exists pg_temp.incoming;
  create temporary table incoming on commit drop as
  select distinct on (trim(m ->> 'id'))
         trim(m ->> 'id') as gymdesk_member_id,
         lower(trim(m ->> 'email')) as email,
         nullif(trim(m ->> 'name'), '') as full_name,
         nullif(trim(m ->> 'plan'), '') as plan,
         coalesce((m ->> 'active')::boolean, false) as active
    from jsonb_array_elements(p_members) m
   where coalesce(trim(m ->> 'id'), '') <> '' and coalesce(m ->> 'email', '') like '%@%';
  get diagnostics v_received = row_count;

  insert into public.gymdesk_roster as r (organization_id, gymdesk_member_id, email, full_name, plan, active, synced_at)
  select p_org, i.gymdesk_member_id, i.email, i.full_name, i.plan,
         i.active and (cardinality(v_plans) = 0 or lower(coalesce(i.plan, '')) = any (v_plans)),
         now()
    from incoming i
  on conflict (organization_id, gymdesk_member_id) do update
     set email = excluded.email, full_name = excluded.full_name, plan = excluded.plan,
         active = excluded.active, synced_at = excluded.synced_at;

  if p_full then
    update public.gymdesk_roster r set active = false, synced_at = now()
     where r.organization_id = p_org and r.active
       and not exists (select 1 from incoming i where i.gymdesk_member_id = r.gymdesk_member_id);
  end if;

  update public.organization_members m set status = 'removed'
    from public.gymdesk_roster r
   where m.organization_id = p_org and m.role = 'member' and m.status = 'active'
     and r.organization_id = p_org and r.gymdesk_member_id = m.gymdesk_member_id and not r.active;
  get diagnostics v_removed = row_count;

  update public.organization_members m set status = 'active'
    from public.gymdesk_roster r
   where m.organization_id = p_org and m.role = 'member' and m.status = 'removed'
     and r.organization_id = p_org and r.gymdesk_member_id = m.gymdesk_member_id and r.active;
  get diagnostics v_restored = row_count;

  return jsonb_build_object(
    'received', v_received,
    'active', (select count(*) from public.gymdesk_roster where organization_id = p_org and active),
    'removed', v_removed,
    'restored', v_restored
  );
end;
$$;

-- Where the signed-in person stands in the member app, linking them to the
-- roster by email on first visit. Returns
-- {access: 'staff'|'member'|'paused'|'removed'|'not_found', role, name,
--  waiver: {id, version, title} | null, waiverAccepted}.
create function public.member_app_status(p_org uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text;
  v_member public.organization_members;
  v_roster public.gymdesk_roster;
  v_access text;
  w public.waivers;
begin
  if auth.uid() is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'Sign in with your email first' using errcode = '42501';
  end if;
  select lower(u.email) into v_email from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null;

  select * into v_member from public.organization_members where organization_id = p_org and user_id = auth.uid();

  if found and v_member.role in ('admin', 'coach') then
    v_access := case when v_member.status = 'active' then 'staff' else 'removed' end;
  else
    -- First visit, or a member whose email or GymDesk record changed: match by email.
    select * into v_roster from public.gymdesk_roster r
     where r.organization_id = p_org and v_email is not null and r.email = v_email
     order by r.active desc, r.synced_at desc limit 1;

    if v_member.user_id is null then
      if v_roster.gymdesk_member_id is null then
        v_access := 'not_found';
      elsif not v_roster.active then
        v_access := 'removed';
      else
        insert into public.organization_members (organization_id, user_id, role, status, gymdesk_member_id)
        values (p_org, auth.uid(), 'member', 'active', v_roster.gymdesk_member_id);
        update public.profiles set full_name = coalesce(full_name, v_roster.full_name) where id = auth.uid();
        v_access := 'member';
      end if;
    elsif v_member.role = 'member' then
      if v_roster.gymdesk_member_id is not null and v_member.gymdesk_member_id is distinct from v_roster.gymdesk_member_id then
        update public.organization_members set gymdesk_member_id = v_roster.gymdesk_member_id
         where organization_id = p_org and user_id = auth.uid();
      end if;
      if v_member.status = 'removed' and v_roster.active then
        update public.organization_members set status = 'active' where organization_id = p_org and user_id = auth.uid();
        v_access := 'member';
      else
        v_access := case v_member.status when 'active' then 'member' when 'paused' then 'paused' else 'removed' end;
      end if;
    else
      v_access := 'not_found'; -- a TV's sign-in
    end if;
  end if;

  select * into w from public.waivers where id = public.current_waiver_id(p_org);
  return jsonb_build_object(
    'access', v_access,
    'name', (select full_name from public.profiles where id = auth.uid()),
    'waiver', case when w.id is null or v_access not in ('member', 'staff') then null
                   else jsonb_build_object('id', w.id, 'version', w.version, 'title', w.title) end,
    'waiverAccepted', public.waiver_ok(p_org)
  );
end;
$$;

-- Records that the caller accepted the gym's current waiver. Recorded once;
-- accepting again returns the first record.
create function public.accept_waiver(p_waiver_id uuid, p_typed_name text, p_device text)
returns public.waiver_acceptances
language plpgsql security definer set search_path = ''
as $$
declare
  w public.waivers;
  a public.waiver_acceptances;
begin
  select * into w from public.waivers where id = p_waiver_id;
  if not found or not public.has_role(w.organization_id, array['admin', 'coach', 'member']) then
    raise exception 'Waiver not found' using errcode = '42501';
  end if;
  if w.id <> public.current_waiver_id(w.organization_id) then
    raise exception 'A newer waiver has been published. Reload to read it.' using errcode = '22023';
  end if;
  if length(trim(coalesce(p_typed_name, ''))) < 2 then
    raise exception 'Type your full name to sign' using errcode = '22023';
  end if;

  insert into public.waiver_acceptances (organization_id, waiver_id, waiver_version, user_id, email, typed_name, device)
  values (w.organization_id, w.id, w.version, auth.uid(),
          (select email from auth.users where id = auth.uid()),
          trim(p_typed_name), left(p_device, 300))
  on conflict (waiver_id, user_id) do nothing
  returning * into a;
  if a.id is null then
    select * into a from public.waiver_acceptances where waiver_id = w.id and user_id = auth.uid();
  end if;
  update public.profiles set full_name = coalesce(full_name, trim(p_typed_name)) where id = auth.uid();
  return a;
end;
$$;

-- Admins publish a new waiver version; every member must accept it again.
create function public.publish_waiver(p_org uuid, p_title text, p_body text)
returns public.waivers
language plpgsql security definer set search_path = ''
as $$
declare
  w public.waivers;
begin
  if not public.has_role(p_org, array['admin']) then
    raise exception 'Only an admin can publish the waiver' using errcode = '42501';
  end if;
  perform 1 from public.organizations where id = p_org for update;
  insert into public.waivers (organization_id, version, title, body, published_by)
  values (p_org, coalesce((select max(version) from public.waivers where organization_id = p_org), 0) + 1,
          trim(p_title), trim(p_body), auth.uid())
  returning * into w;
  return w;
end;
$$;

-- Coaches and admins pause or restore a member's app access by hand.
-- A member removed by GymDesk stays removed until GymDesk says otherwise.
create function public.set_member_paused(p_org uuid, p_user_id uuid, p_paused boolean)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_status text;
begin
  if not public.has_role(p_org, array['admin', 'coach']) then
    raise exception 'Only the gym''s staff can change member access' using errcode = '42501';
  end if;
  update public.organization_members
     set status = case when p_paused then 'paused' else 'active' end
   where organization_id = p_org and user_id = p_user_id and role = 'member'
     and status = case when p_paused then 'active' else 'paused' end
  returning status into v_status;
  if v_status is null then
    select status into v_status from public.organization_members
     where organization_id = p_org and user_id = p_user_id and role = 'member';
    if v_status is null then
      raise exception 'Member not found' using errcode = '22023';
    end if;
  end if;
  return v_status;
end;
$$;

-- The members list for the coach page: everyone on the roster or signed in.
create function public.member_list(p_org uuid)
returns table (
  user_id uuid, gymdesk_member_id text, email text, full_name text, plan text,
  gymdesk_active boolean, status text, waiver_version int, waiver_accepted_at timestamptz, synced_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.has_role(p_org, array['admin', 'coach']) then
    raise exception 'Only the gym''s staff can see members' using errcode = '42501';
  end if;
  return query
  with m as (
    select om.user_id, om.gymdesk_member_id, om.status, p.email, p.full_name
      from public.organization_members om
      left join public.profiles p on p.id = om.user_id
     where om.organization_id = p_org and om.role = 'member'
  )
  select m.user_id,
         coalesce(m.gymdesk_member_id, r.gymdesk_member_id),
         coalesce(r.email, lower(m.email)),
         coalesce(m.full_name, r.full_name),
         r.plan,
         r.active,
         coalesce(m.status, 'not signed in'),
         a.waiver_version,
         a.accepted_at,
         r.synced_at
    from m
    full join (select * from public.gymdesk_roster where organization_id = p_org) r
      on r.gymdesk_member_id = m.gymdesk_member_id
    left join lateral (
      select wa.waiver_version, wa.accepted_at from public.waiver_acceptances wa
       where m.user_id is not null and wa.user_id = m.user_id and wa.organization_id = p_org
       order by wa.waiver_version desc limit 1
    ) a on true
   order by coalesce(m.full_name, r.full_name, r.email, m.email);
end;
$$;

-- The home library: the newest published version of each home workout.
-- Members need the current waiver accepted; staff can always look.
create function public.home_library(p_org uuid)
returns setof public.workout_versions
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not (public.has_role(p_org, array['admin', 'coach'])
          or (public.has_role(p_org, array['member']) and public.waiver_ok(p_org))) then
    raise exception 'Accept the waiver to open the workouts' using errcode = '42501';
  end if;
  return query
  select v.* from public.workouts w
    join public.workout_versions v on v.workout_id = w.id and v.version = w.current_version
   where w.organization_id = p_org and w.audience = 'home' and w.archived_at is null
   order by v.published_at desc;
end;
$$;

revoke execute on function
  public.waivers_frozen(),
  public.is_live_home_workout(uuid),
  public.current_waiver_id(uuid),
  public.waiver_ok(uuid),
  public.apply_gymdesk_roster(uuid, jsonb, boolean),
  public.member_app_status(uuid),
  public.accept_waiver(uuid, text, text),
  public.publish_waiver(uuid, text, text),
  public.set_member_paused(uuid, uuid, boolean),
  public.member_list(uuid),
  public.home_library(uuid)
from public, anon;
grant execute on function
  public.is_live_home_workout(uuid),
  public.current_waiver_id(uuid),
  public.waiver_ok(uuid),
  public.apply_gymdesk_roster(uuid, jsonb, boolean),
  public.member_app_status(uuid),
  public.accept_waiver(uuid, text, text),
  public.publish_waiver(uuid, text, text),
  public.set_member_paused(uuid, uuid, boolean),
  public.member_list(uuid),
  public.home_library(uuid)
to authenticated;
grant execute on function public.apply_gymdesk_roster(uuid, jsonb, boolean) to service_role;
