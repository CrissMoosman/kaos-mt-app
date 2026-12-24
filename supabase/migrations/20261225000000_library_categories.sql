-- The home library gets categories, a workout of the day and a workout of the week.
--
-- Coaches make the categories and put each home workout in one (or none).
-- A category belongs to the workout, not to a published version, so moving a
-- workout to another category doesn't need a new version.
--
-- Featured workouts are planned by date: one per day, one per week (weeks
-- start on Monday). "Today" is the gym's date, in the time zone named in its
-- settings (`timezone`), Helena's by default.

-- ---------------------------------------------------------------------------
-- Categories
-- ---------------------------------------------------------------------------

create table public.workout_categories (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 40),
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (id, organization_id)
);
create unique index workout_categories_name on public.workout_categories (organization_id, lower(trim(name)))
  where archived_at is null;

alter table public.workout_categories enable row level security;

create policy "staff see categories" on public.workout_categories
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff add categories" on public.workout_categories
  for insert to authenticated with check (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff edit categories" on public.workout_categories
  for update to authenticated
  using (public.has_role(organization_id, array['admin', 'coach']))
  with check (public.has_role(organization_id, array['admin', 'coach']));
-- No delete: a category is archived, and its workouts go back to uncategorised.

-- Workouts can be pointed at a category in the same gym only.
alter table public.workouts add constraint workouts_id_org unique (id, organization_id);
alter table public.workouts add column category_id uuid;
alter table public.workouts add constraint workouts_category_fk
  foreign key (category_id, organization_id)
  references public.workout_categories (id, organization_id)
  on delete set null (category_id);

-- Archiving a category takes its workouts out of it.
create function public.workout_categories_after_archive()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.archived_at is not null and old.archived_at is null then
    update public.workouts set category_id = null where category_id = new.id;
  end if;
  return new;
end;
$$;
create trigger workout_categories_after_archive
  after update of archived_at on public.workout_categories
  for each row execute function public.workout_categories_after_archive();

create function public.workouts_check_category()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.category_id is not null and new.category_id is distinct from old.category_id
     and exists (select 1 from public.workout_categories c where c.id = new.category_id and c.archived_at is not null) then
    raise exception 'That category was removed' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger workouts_check_category
  before insert or update of category_id on public.workouts
  for each row execute function public.workouts_check_category();

-- ---------------------------------------------------------------------------
-- Workout of the day and of the week
-- ---------------------------------------------------------------------------

create table public.featured_workouts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  kind text not null check (kind in ('day', 'week')),
  starts_on date not null,
  workout_id uuid not null,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  unique (organization_id, kind, starts_on),
  foreign key (workout_id, organization_id) references public.workouts (id, organization_id) on delete cascade,
  constraint week_starts_monday check (kind = 'day' or extract(isodow from starts_on) = 1)
);

alter table public.featured_workouts enable row level security;

create policy "staff see featured" on public.featured_workouts
  for select to authenticated using (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff feature workouts" on public.featured_workouts
  for insert to authenticated with check (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff change featured" on public.featured_workouts
  for update to authenticated
  using (public.has_role(organization_id, array['admin', 'coach']))
  with check (public.has_role(organization_id, array['admin', 'coach']));
create policy "staff unfeature" on public.featured_workouts
  for delete to authenticated using (public.has_role(organization_id, array['admin', 'coach']));

-- Only a published home workout can be featured.
create function public.featured_workouts_check()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.workouts w
     where w.id = new.workout_id and w.audience = 'home' and w.archived_at is null and w.current_version is not null
  ) then
    raise exception 'Only a published home workout can be featured' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger featured_workouts_check
  before insert or update on public.featured_workouts
  for each row execute function public.featured_workouts_check();

-- The gym's date today, in its own time zone.
create function public.gym_today(p_org uuid)
returns date
language sql stable security definer set search_path = ''
as $$
  select (now() at time zone coalesce(
    (select tz.name from public.organizations o
       join pg_catalog.pg_timezone_names tz on tz.name = o.settings ->> 'timezone'
      where o.id = p_org),
    'America/Denver'))::date;
$$;

-- What the member library needs besides the workouts themselves: the
-- categories, which workout is in which, and today's and this week's picks.
-- Same rule as home_library: staff, or members who accepted the waiver.
create function public.library_extras(p_org uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_today date;
  v_monday date;
begin
  if not (public.has_role(p_org, array['admin', 'coach'])
          or (public.has_role(p_org, array['member']) and public.waiver_ok(p_org))) then
    raise exception 'Accept the waiver to open the workouts' using errcode = '42501';
  end if;
  v_today := public.gym_today(p_org);
  v_monday := v_today - (extract(isodow from v_today)::int - 1);
  return jsonb_build_object(
    'today', v_today,
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) order by lower(c.name))
        from public.workout_categories c
       where c.organization_id = p_org and c.archived_at is null), '[]'::jsonb),
    'workoutCategory', coalesce((
      select jsonb_object_agg(w.id, w.category_id)
        from public.workouts w
       where w.organization_id = p_org and w.audience = 'home' and w.archived_at is null
         and w.current_version is not null and w.category_id is not null), '{}'::jsonb),
    'day', (
      select f.workout_id from public.featured_workouts f
        join public.workouts w on w.id = f.workout_id
       where f.organization_id = p_org and f.kind = 'day' and f.starts_on = v_today
         and w.audience = 'home' and w.archived_at is null and w.current_version is not null),
    'week', (
      select f.workout_id from public.featured_workouts f
        join public.workouts w on w.id = f.workout_id
       where f.organization_id = p_org and f.kind = 'week' and f.starts_on = v_monday
         and w.audience = 'home' and w.archived_at is null and w.current_version is not null)
  );
end;
$$;

revoke execute on function
  public.workout_categories_after_archive(),
  public.workouts_check_category(),
  public.featured_workouts_check(),
  public.gym_today(uuid),
  public.library_extras(uuid)
from public, anon;
grant execute on function public.gym_today(uuid), public.library_extras(uuid) to authenticated;

grant select, insert, update, delete on public.workout_categories, public.featured_workouts
  to anon, authenticated, service_role;
