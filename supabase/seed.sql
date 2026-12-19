-- Local development data: the gym and its main room. The first person to sign
-- in claims admin (allow_bootstrap), then pairs the TV from the coach page.
insert into public.organizations (id, name, slug, settings)
values ('00000000-0000-4000-8000-000000000001', 'KAOSMT', 'kaosmt', '{"allow_bootstrap": true}')
on conflict (id) do nothing;

insert into public.rooms (id, organization_id, name)
values ('00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000001', 'Main floor')
on conflict (id) do nothing;
