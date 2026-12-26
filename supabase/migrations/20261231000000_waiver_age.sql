-- Members confirm they're at least 18 when they accept the waiver, as a
-- separate checkbox, and the acceptance records it.

alter table public.waiver_acceptances
  add column age_confirmed boolean not null default false;

drop function public.accept_waiver(uuid, text, text);

-- As before, plus p_age_confirmed, which must be true.
create function public.accept_waiver(p_waiver_id uuid, p_typed_name text, p_device text, p_age_confirmed boolean default false)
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
  if p_age_confirmed is not true then
    raise exception 'You must be at least 18 to use the app' using errcode = '22023';
  end if;

  insert into public.waiver_acceptances (organization_id, waiver_id, waiver_version, user_id, email, typed_name, device, age_confirmed)
  values (w.organization_id, w.id, w.version, auth.uid(),
          (select email from auth.users where id = auth.uid()),
          trim(p_typed_name), left(p_device, 300), true)
  on conflict (waiver_id, user_id) do nothing
  returning * into a;
  if a.id is null then
    select * into a from public.waiver_acceptances where waiver_id = w.id and user_id = auth.uid();
  end if;
  update public.profiles set full_name = coalesce(full_name, trim(p_typed_name)) where id = auth.uid();
  return a;
end;
$$;

revoke execute on function public.accept_waiver(uuid, text, text, boolean) from public, anon;
grant execute on function public.accept_waiver(uuid, text, text, boolean) to authenticated;
