-- Who may set up a new gym. Before this, whoever signed in first while
-- `allow_bootstrap` was on became admin, which on a public site could be anyone.
-- Now, when the gym's settings name an `admin_email`, only that person can.
--
-- The address isn't kept in the repo. Set it in each database:
--   update public.organizations
--      set settings = settings || jsonb_build_object('admin_email', 'owner@example.com')
--    where id = '00000000-0000-4000-8000-000000000001';

create or replace function public.bootstrap_email_ok(p_settings jsonb)
returns boolean
language sql stable set search_path = ''
as $$
  select coalesce(nullif(trim(p_settings ->> 'admin_email'), ''), '') = ''
      or lower(trim(p_settings ->> 'admin_email')) = lower(coalesce(auth.jwt() ->> 'email', ''));
$$;

create or replace function public.claim_first_admin(p_org uuid)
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
   where id = p_org
     and (settings ->> 'allow_bootstrap')::boolean is true
     and public.bootstrap_email_ok(settings);
  if not found then
    return false;
  end if;

  insert into public.organization_members (organization_id, user_id, role)
  values (p_org, auth.uid(), 'admin')
  on conflict (organization_id, user_id) do update set role = 'admin', status = 'active';
  return true;
end;
$$;

-- Gyms this person may set up, for the coach page. Names only.
create or replace function public.bootstrap_gyms()
returns table (id uuid, name text)
language sql stable security definer set search_path = ''
as $$
  select o.id, o.name
    from public.organizations o
   where (o.settings ->> 'allow_bootstrap')::boolean is true
     and public.bootstrap_email_ok(o.settings);
$$;

revoke execute on function public.bootstrap_email_ok(jsonb) from public, anon, authenticated;
