-- Coaches can put members on a program before they've signed in to the app.
--
-- Until someone signs in there's no account to point at, so the assignment is
-- kept by email (the address on the roster). When that person first signs in
-- and becomes a member of the gym, their waiting assignments turn into normal
-- program memberships.

create table public.training_program_invites (
  program_id uuid not null,
  organization_id uuid not null,
  email text not null check (email = lower(trim(email)) and email like '%@%'),
  created_at timestamptz not null default now(),
  primary key (program_id, email),
  foreign key (program_id, organization_id)
    references public.training_programs (id, organization_id) on delete cascade
);
create index training_program_invites_email on public.training_program_invites (organization_id, email);

alter table public.training_program_invites enable row level security;

create policy "staff see program invites" on public.training_program_invites
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff add program invites" on public.training_program_invites
  for insert to authenticated with check (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff remove program invites" on public.training_program_invites
  for delete to authenticated using (public.has_role(organization_id, array['admin', 'coach']));

grant select, insert, delete on public.training_program_invites to authenticated, service_role;

-- An invite for someone who is already a member of the gym (they signed in
-- while the coach was editing) goes straight onto the program instead.
create function public.program_invite_for_member()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid;
begin
  select om.user_id into v_user
    from public.organization_members om
    join auth.users u on u.id = om.user_id
   where om.organization_id = new.organization_id and om.role = 'member' and lower(u.email) = new.email
   limit 1;
  if v_user is null then
    return new;
  end if;
  insert into public.training_program_members (program_id, organization_id, user_id)
  values (new.program_id, new.organization_id, v_user)
  on conflict do nothing;
  return null;
end;
$$;
create trigger program_invite_for_member before insert on public.training_program_invites
  for each row execute function public.program_invite_for_member();

-- When someone becomes a member of the gym (first sign-in), the programs
-- waiting for their email become theirs.
create function public.claim_program_invites()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text;
begin
  if new.role <> 'member' or new.user_id is null then
    return new;
  end if;
  select lower(u.email) into v_email from auth.users u where u.id = new.user_id;
  if v_email is null then
    return new;
  end if;
  insert into public.training_program_members (program_id, organization_id, user_id)
  select i.program_id, i.organization_id, new.user_id
    from public.training_program_invites i
   where i.organization_id = new.organization_id and i.email = v_email
  on conflict do nothing;
  delete from public.training_program_invites
   where organization_id = new.organization_id and email = v_email;
  return new;
end;
$$;
create trigger claim_program_invites after insert on public.organization_members
  for each row execute function public.claim_program_invites();

revoke execute on function public.program_invite_for_member(), public.claim_program_invites() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Saving a program: p_invites, when given, replaces who is waiting to follow
-- it by email. Only addresses on the gym's roster are kept.
-- ---------------------------------------------------------------------------

drop function public.save_training_program(uuid, uuid, text, text, date, int, jsonb, uuid[]);

create function public.save_training_program(
  p_org uuid,
  p_id uuid,
  p_name text,
  p_description text,
  p_starts_on date,
  p_weeks int,
  p_days jsonb,
  p_members uuid[] default null,
  p_invites text[] default null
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

  if p_members is not null then
    delete from public.training_program_members
     where program_id = v_id and not (user_id = any (p_members));
    insert into public.training_program_members (program_id, organization_id, user_id)
    select v_id, p_org, om.user_id
      from public.organization_members om
     where om.organization_id = p_org and om.role = 'member' and om.user_id = any (p_members)
    on conflict do nothing;
  end if;

  if p_invites is not null then
    delete from public.training_program_invites
     where program_id = v_id
       and not (email = any (array(select lower(trim(x)) from unnest(p_invites) x)));
    -- Someone who signed in meanwhile goes straight onto the program (trigger).
    insert into public.training_program_invites (program_id, organization_id, email)
    select distinct v_id, p_org, r.email
      from public.gymdesk_roster r
     where r.organization_id = p_org
       and r.email = any (array(select lower(trim(x)) from unnest(p_invites) x))
    on conflict do nothing;
  end if;

  return v_id;
end;
$$;

revoke execute on function public.save_training_program(uuid, uuid, text, text, date, int, jsonb, uuid[], text[]) from public, anon;
grant execute on function public.save_training_program(uuid, uuid, text, text, date, int, jsonb, uuid[], text[]) to authenticated;
