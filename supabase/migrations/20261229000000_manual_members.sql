-- Members a coach adds by hand, for people who aren't (or aren't yet) in
-- GymDesk. They go on the same roster a GymDesk sync fills, with source
-- 'manual' and an id of 'manual:<email>', so the member app lets them sign in
-- exactly like a GymDesk member. A full GymDesk sync never touches them; a
-- coach turns their access off and on.

alter table public.gymdesk_roster
  add column source text not null default 'gymdesk' check (source in ('gymdesk', 'manual'));

-- Same as before, except that manual entries are left alone: an incoming
-- 'manual:' id is ignored, and a full sync doesn't switch manual entries off.
create or replace function public.apply_gymdesk_roster(p_org uuid, p_members jsonb, p_full boolean default true)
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
   where coalesce(trim(m ->> 'id'), '') <> '' and coalesce(m ->> 'email', '') like '%@%'
     and trim(m ->> 'id') not like 'manual:%';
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
     where r.organization_id = p_org and r.active and r.source = 'gymdesk'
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

-- Adds someone by email (or updates their name and note if already added by
-- hand). They can then sign in at /app with that email. Returns
-- {status: 'added'|'updated'|'already_in_gymdesk'}.
create function public.add_manual_member(p_org uuid, p_email text, p_name text default null, p_plan text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_name text := nullif(trim(coalesce(p_name, '')), '');
  v_plan text := nullif(trim(coalesce(p_plan, '')), '');
  v_id text;
  v_existed boolean;
begin
  if not public.has_role(p_org, array['admin', 'coach']) then
    raise exception 'Only the gym''s staff can add members' using errcode = '42501';
  end if;
  if v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' or length(v_email) > 254 then
    raise exception 'Enter a valid email address' using errcode = '22023';
  end if;
  if length(coalesce(v_name, '')) > 100 or length(coalesce(v_plan, '')) > 60 then
    raise exception 'Name or note is too long' using errcode = '22023';
  end if;
  if exists (select 1 from public.gymdesk_roster
              where organization_id = p_org and email = v_email and source = 'gymdesk' and active) then
    return jsonb_build_object('status', 'already_in_gymdesk');
  end if;

  v_id := 'manual:' || v_email;
  v_existed := exists (select 1 from public.gymdesk_roster where organization_id = p_org and gymdesk_member_id = v_id);
  insert into public.gymdesk_roster (organization_id, gymdesk_member_id, email, full_name, plan, active, source, synced_at)
  values (p_org, v_id, v_email, v_name, v_plan, true, 'manual', now())
  on conflict (organization_id, gymdesk_member_id) do update
     set full_name = coalesce(excluded.full_name, public.gymdesk_roster.full_name),
         plan = coalesce(excluded.plan, public.gymdesk_roster.plan),
         active = true, synced_at = now();

  -- Someone who lost access and is added again gets it back.
  update public.organization_members set status = 'active'
   where organization_id = p_org and role = 'member' and status = 'removed' and gymdesk_member_id = v_id;

  return jsonb_build_object('status', case when v_existed then 'updated' else 'added' end);
end;
$$;

-- Turns a hand-added member's access off ('removed') or back on.
create function public.set_manual_member_active(p_org uuid, p_email text, p_active boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_id text := 'manual:' || lower(trim(coalesce(p_email, '')));
begin
  if not public.has_role(p_org, array['admin', 'coach']) then
    raise exception 'Only the gym''s staff can change member access' using errcode = '42501';
  end if;
  update public.gymdesk_roster set active = p_active, synced_at = now()
   where organization_id = p_org and gymdesk_member_id = v_id and source = 'manual';
  if not found then
    raise exception 'That member wasn''t added by hand' using errcode = '22023';
  end if;
  update public.organization_members
     set status = case when p_active then 'active' else 'removed' end
   where organization_id = p_org and role = 'member' and gymdesk_member_id = v_id
     and status = case when p_active then 'removed' else 'active' end;
end;
$$;

-- member_list gains the roster entry's source.
drop function public.member_list(uuid);
create function public.member_list(p_org uuid)
returns table (
  user_id uuid, gymdesk_member_id text, email text, full_name text, plan text,
  gymdesk_active boolean, status text, waiver_version int, waiver_accepted_at timestamptz, synced_at timestamptz,
  source text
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
         r.synced_at,
         r.source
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

revoke execute on function
  public.add_manual_member(uuid, text, text, text),
  public.set_manual_member_active(uuid, text, boolean),
  public.member_list(uuid)
from public, anon;
grant execute on function
  public.add_manual_member(uuid, text, text, text),
  public.set_manual_member_active(uuid, text, boolean),
  public.member_list(uuid)
to authenticated;
