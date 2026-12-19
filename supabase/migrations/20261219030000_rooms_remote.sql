-- Week 5: rooms with one sound TV each, TV heartbeats for the phone remote,
-- and pinned workouts for the remote's Today screen.

-- ---------------------------------------------------------------------------
-- Displays: which one plays sound, and when each was last seen.
-- ---------------------------------------------------------------------------

alter table public.displays
  add column plays_audio boolean not null default false,
  add column last_seen_at timestamptz,
  add column audio_armed boolean not null default false;

-- Exactly one TV per room rings the bells; the others stay silent so the
-- sound doesn't echo.
create unique index displays_one_audio_per_room on public.displays (room_id) where plays_audio;

update public.displays d
   set plays_audio = true
 where d.id in (select distinct on (room_id) id from public.displays order by room_id, paired_at);

-- A room with TVs always has a sound TV: the longest-paired one, unless a
-- coach picked another.
create function public.ensure_room_audio(p_room_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.displays where room_id = p_room_id and plays_audio) then
    update public.displays
       set plays_audio = true
     where id = (select id from public.displays where room_id = p_room_id order by paired_at, id limit 1);
  end if;
end;
$$;

-- A TV moved to another room stops being the sound TV of either room until
-- the rule above picks again.
create function public.displays_before_update()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  -- People editing the table directly (admins renaming a TV) can't change
  -- these; the TV reports its own status through display_heartbeat, and the
  -- sound TV changes only through set_audio_display.
  if current_user = 'authenticated' then
    new.last_seen_at := old.last_seen_at;
    new.audio_armed := old.audio_armed;
    new.plays_audio := old.plays_audio;
    new.user_id := old.user_id;
    new.organization_id := old.organization_id;
  end if;
  if new.room_id is distinct from old.room_id then
    new.plays_audio := false;
  end if;
  return new;
end;
$$;

create trigger displays_before_update
  before update on public.displays
  for each row execute function public.displays_before_update();

create function public.displays_after_change()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    perform public.ensure_room_audio(old.room_id);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    perform public.ensure_room_audio(new.room_id);
  end if;
  return null;
end;
$$;

create trigger displays_after_insert_delete
  after insert or delete on public.displays
  for each row execute function public.displays_after_change();
create trigger displays_after_room_change
  after update of room_id on public.displays
  for each row execute function public.displays_after_change();

-- A coach picks which TV in a room plays sound.
create function public.set_audio_display(p_display_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  d public.displays;
begin
  select * into d from public.displays where id = p_display_id;
  if not found or not public.has_role(d.organization_id, array['admin', 'coach']) then
    raise exception 'TV not found' using errcode = '42501';
  end if;
  if d.plays_audio then
    return;
  end if;
  update public.displays set plays_audio = false where room_id = d.room_id and plays_audio;
  update public.displays set plays_audio = true where id = d.id;
end;
$$;

-- A paired TV reports in every few seconds: that it is on, and whether its
-- sound is armed. The answer tells it whether it is the room's sound TV.
create function public.display_heartbeat(p_audio_armed boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  d public.displays;
begin
  update public.displays
     set last_seen_at = now(), audio_armed = coalesce(p_audio_armed, false)
   where user_id = auth.uid()
   returning * into d;
  if not found then
    return jsonb_build_object('paired', false);
  end if;
  return jsonb_build_object('paired', true, 'displayId', d.id, 'roomId', d.room_id, 'playsAudio', d.plays_audio);
end;
$$;

-- display_status also says whether this TV plays sound.
create or replace function public.display_status()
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

  select dp.id, dp.name, dp.room_id, dp.plays_audio, r.name as room_name, o.name as gym_name
    into d
    from public.displays dp
    join public.rooms r on r.id = dp.room_id
    join public.organizations o on o.id = dp.organization_id
   where dp.user_id = auth.uid();
  if found then
    return jsonb_build_object(
      'paired', true, 'displayId', d.id, 'displayName', d.name,
      'roomId', d.room_id, 'roomName', d.room_name, 'gymName', d.gym_name,
      'playsAudio', d.plays_audio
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

-- The remote shows the TVs' status live.
alter publication supabase_realtime add table public.displays;

-- ---------------------------------------------------------------------------
-- Workouts: pinned ones come first on the remote's Today screen.
-- ---------------------------------------------------------------------------

alter table public.workouts add column pinned boolean not null default false;

-- ---------------------------------------------------------------------------
-- Rooms: names are required and unique within a gym.
-- ---------------------------------------------------------------------------

alter table public.rooms add constraint rooms_name_not_blank check (length(trim(name)) > 0);
create unique index rooms_unique_name on public.rooms (organization_id, lower(trim(name)));

revoke execute on function
  public.ensure_room_audio(uuid),
  public.displays_after_change(),
  public.displays_before_update()
from public, anon, authenticated;
revoke execute on function public.set_audio_display(uuid), public.display_heartbeat(boolean) from public, anon;
grant execute on function public.set_audio_display(uuid), public.display_heartbeat(boolean) to authenticated;
