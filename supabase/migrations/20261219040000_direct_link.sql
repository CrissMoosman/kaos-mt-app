-- Week 6: keep class running when the internet drops.
--
-- While online, the coach's phone and the room's TVs open a direct link over
-- the gym Wi-Fi (WebRTC). They exchange the set-up messages on a private
-- Realtime channel, "direct:<room id>", that only the room's coaches and its
-- own TVs can use. Offline, commands travel over that link; the TV keeps the
-- newest state and writes it back with session_sync when it reconnects.

-- Who may use a room's direct-link channel: staff of the gym, and TVs paired
-- to that room.
create function public.can_use_direct_channel(p_topic text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
      from public.rooms r
     where p_topic = 'direct:' || r.id::text
       and (public.has_role(r.organization_id, array['admin', 'coach']) or r.id = public.my_display_room())
  );
$$;

create policy "room staff and TVs receive direct-link messages" on realtime.messages
  for select to authenticated
  using (realtime.messages.extension = 'broadcast' and public.can_use_direct_channel(realtime.topic()));

create policy "room staff and TVs send direct-link messages" on realtime.messages
  for insert to authenticated
  with check (realtime.messages.extension = 'broadcast' and public.can_use_direct_channel(realtime.topic()));

-- A screen that kept a class running offline writes its state back. The newer
-- state (higher seq) wins; on a tie the database's stays.
create function public.session_sync(p_session_id uuid, p_state jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s public.sessions;
  v_seq int;
  v_status text;
begin
  select * into s from public.sessions where id = p_session_id for update;
  if not found or not coalesce(
    public.has_role(s.organization_id, array['admin', 'coach'])
    or s.room_id = public.my_display_room(),
    false
  ) then
    raise exception 'Session not found' using errcode = '42501';
  end if;

  v_seq := (p_state ->> 'seq')::int;
  v_status := p_state ->> 'status';
  if v_seq is null or v_status is null or v_status not in ('lobby', 'running', 'paused', 'ended') then
    return jsonb_build_object('ok', false, 'reason', 'invalid', 'session', to_jsonb(s));
  end if;
  if s.status = 'ended' then
    return jsonb_build_object('ok', false, 'reason', 'ended', 'session', to_jsonb(s));
  end if;
  if v_seq <= s.seq then
    return jsonb_build_object('ok', false, 'reason', 'stale', 'session', to_jsonb(s));
  end if;

  update public.sessions
     set state = p_state, seq = v_seq, status = v_status, updated_at = now()
   where id = s.id
   returning * into s;

  insert into public.session_events (session_id, organization_id, seq, type, args, sender)
  values (s.id, s.organization_id, s.seq, 'sync', '{}'::jsonb, auth.uid());

  return jsonb_build_object('ok', true, 'session', to_jsonb(s));
end;
$$;

revoke execute on function public.can_use_direct_channel(text), public.session_sync(uuid, jsonb) from public, anon;
grant execute on function public.can_use_direct_channel(text), public.session_sync(uuid, jsonb) to authenticated;
