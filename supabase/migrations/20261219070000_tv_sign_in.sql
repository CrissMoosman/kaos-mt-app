-- Members show workouts on their own smart TV: the TV shows a short code,
-- the member approves it from their phone, and the TV signs in as them.
--
-- Flow (device-code style):
--  1. The TV asks the server (POST /api/tv-login, service role) to start: a
--     row with a code to show and the hash of a secret only the TV knows.
--  2. The member, signed in on their phone, enters the code: approve_tv_login.
--  3. The TV polls with its secret: tv_login_claim (service role) hands back
--     who approved it, once; the server then signs the TV in as that member.

create table public.tv_logins (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  code text not null unique,
  poll_hash text not null unique,
  user_id uuid references auth.users (id) on delete cascade,
  approved_at timestamptz,
  consumed_at timestamptz,
  expires_at timestamptz not null default now() + interval '10 minutes',
  created_at timestamptz not null default now()
);

-- No policies: only the functions below (and the server) touch it.
alter table public.tv_logins enable row level security;

-- Server only. Makes a new code; p_poll_hash is sha256 of the TV's secret.
create function public.tv_login_start(p_org uuid, p_poll_hash text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_code text;
  v_row public.tv_logins;
  i int;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Server only' using errcode = '42501';
  end if;
  if p_poll_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Bad poll hash' using errcode = '22023';
  end if;
  delete from public.tv_logins where expires_at < now() - interval '1 day';
  if (select count(*) from public.tv_logins where organization_id = p_org and expires_at > now() and consumed_at is null) >= 500 then
    raise exception 'Too many TVs waiting to sign in. Try again in a few minutes.' using errcode = '53400';
  end if;

  for attempt in 1..5 loop
    v_code := '';
    for i in 1..8 loop
      v_code := v_code || substr(alphabet, 1 + (get_byte(extensions.gen_random_bytes(1), 0) % length(alphabet)), 1);
    end loop;
    begin
      insert into public.tv_logins (organization_id, code, poll_hash)
      values (p_org, v_code, p_poll_hash)
      returning * into v_row;
      exit;
    exception when unique_violation then
      if attempt = 5 then raise; end if;
    end;
  end loop;
  return jsonb_build_object('code', v_row.code, 'expiresAt', v_row.expires_at);
end;
$$;

-- The member, on their phone, approves the code shown on the TV.
create function public.approve_tv_login(p_code text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_code text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  t public.tv_logins;
begin
  if auth.uid() is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'Sign in on your phone first' using errcode = '42501';
  end if;
  select * into t from public.tv_logins where code = v_code for update;
  if not found or t.expires_at < now() or t.consumed_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'That code isn’t valid. Check the TV for a new one.');
  end if;
  if t.approved_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'That TV has already been approved.');
  end if;
  if not (public.has_role(t.organization_id, array['admin', 'coach'])
          or (public.has_role(t.organization_id, array['member']) and public.waiver_ok(t.organization_id))) then
    return jsonb_build_object('ok', false, 'reason', 'Your account can’t open workouts yet.');
  end if;
  update public.tv_logins set user_id = auth.uid(), approved_at = now() where id = t.id;
  return jsonb_build_object('ok', true);
end;
$$;

-- Server only. The TV's poll: 'waiting', 'expired', or once approved, who
-- approved it (and the login can't be used again).
create function public.tv_login_claim(p_poll_hash text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  t public.tv_logins;
  v_email text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Server only' using errcode = '42501';
  end if;
  select * into t from public.tv_logins where poll_hash = p_poll_hash for update;
  if not found or t.consumed_at is not null or t.expires_at < now() then
    return jsonb_build_object('status', 'expired');
  end if;
  if t.approved_at is null then
    return jsonb_build_object('status', 'waiting', 'expiresAt', t.expires_at);
  end if;
  -- Access may have changed since approval (paused, removed): check again.
  if not (exists (select 1 from public.organization_members m
                   where m.organization_id = t.organization_id and m.user_id = t.user_id and m.status = 'active')) then
    update public.tv_logins set consumed_at = now() where id = t.id;
    return jsonb_build_object('status', 'expired');
  end if;
  select email into v_email from auth.users where id = t.user_id;
  update public.tv_logins set consumed_at = now() where id = t.id;
  return jsonb_build_object('status', 'approved', 'userId', t.user_id, 'email', v_email);
end;
$$;

revoke execute on function
  public.tv_login_start(uuid, text),
  public.approve_tv_login(text),
  public.tv_login_claim(text)
from public, anon, authenticated;
grant execute on function public.approve_tv_login(text) to authenticated;
grant execute on function public.tv_login_start(uuid, text), public.tv_login_claim(text) to service_role;
