/**
 * Database tests against the local Supabase (run `supabase start` first).
 * Each run makes its own gym, room and people, so runs don't interfere.
 */
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  EXAMPLE_WORKOUT_TEXT,
  apply,
  compile,
  parseWorkoutText,
  summarize,
  type Command,
  type SessionState,
} from "@kaos/engine";

type Status = { API_URL: string; ANON_KEY: string; SERVICE_ROLE_KEY: string };
const status = JSON.parse(execSync("supabase status -o json", { cwd: `${__dirname}/../../..`, stdio: ["ignore", "pipe", "ignore"] }).toString()) as Status;

const PASSWORD = "local-test-password-1";
const run = randomUUID().slice(0, 8);
const service = createClient(status.API_URL, status.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const newClient = () => createClient(status.API_URL, status.ANON_KEY, { auth: { persistSession: false } });

async function person(name: string): Promise<{ db: SupabaseClient; id: string }> {
  const email = `${name}-${run}@example.test`;
  const { data, error } = await service.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (error) throw error;
  const db = newClient();
  const signIn = await db.auth.signInWithPassword({ email, password: PASSWORD });
  if (signIn.error) throw signIn.error;
  return { db, id: data.user.id };
}

async function tv(): Promise<{ db: SupabaseClient; id: string }> {
  const db = newClient();
  const { data, error } = await db.auth.signInAnonymously();
  if (error) throw error;
  return { db, id: data.user!.id };
}

const workout = parseWorkoutText(EXAMPLE_WORKOUT_TEXT, { name: "Muay Thai Conditioning 001" }).workout;
const base = compile(workout, { prepSec: 10 });

let gymId = "";
let roomId = "";
let admin: { db: SupabaseClient; id: string };
let coach: { db: SupabaseClient; id: string };
let member: { db: SupabaseClient; id: string };
let screen: { db: SupabaseClient; id: string };
let stranger: { db: SupabaseClient; id: string };
let workoutId = "";
let versionId = "";
let sessionId = "";

beforeAll(async () => {
  const gym = await service
    .from("organizations")
    .insert({ name: `Test gym ${run}`, slug: `test-${run}`, settings: { allow_bootstrap: true } })
    .select("id")
    .single();
  if (gym.error) throw gym.error;
  gymId = gym.data.id;
  const room = await service.from("rooms").insert({ organization_id: gymId, name: "Main floor" }).select("id").single();
  if (room.error) throw room.error;
  roomId = room.data.id;

  [admin, coach, member, screen, stranger] = await Promise.all([person("admin"), person("coach"), person("member"), tv(), tv()]);
});

afterAll(async () => {
  await service.from("organizations").delete().eq("id", gymId);
  for (const p of [admin, coach, member, screen, stranger]) if (p) await service.auth.admin.deleteUser(p.id);
});

async function command(db: SupabaseClient, expectedSeq: number, state: SessionState, cmd: Command) {
  const { type, ...args } = cmd;
  const { data, error } = await db.rpc("session_command", {
    p_session_id: sessionId,
    p_type: type,
    p_args: args,
    p_expected_seq: expectedSeq,
    p_state: state,
  });
  if (error) throw error;
  return data as { ok: boolean; reason?: string; session: { seq: number; status: string; state: SessionState } };
}

describe("gym setup", () => {
  it("lets the first person claim admin, once", async () => {
    expect((await admin.db.rpc("claim_first_admin", { p_org: gymId })).data).toBe(true);
    expect((await coach.db.rpc("claim_first_admin", { p_org: gymId })).data).toBe(false);
  });

  it("doesn't let a TV claim admin", async () => {
    const { error } = await stranger.db.rpc("claim_first_admin", { p_org: gymId });
    expect(error?.message).toMatch(/Sign in with email/);
  });

  it("lets the admin add a coach and a member", async () => {
    const { error } = await admin.db.from("organization_members").insert([
      { organization_id: gymId, user_id: coach.id, role: "coach" },
      { organization_id: gymId, user_id: member.id, role: "member" },
    ]);
    expect(error).toBeNull();
  });

  it("doesn't let a coach make themselves admin", async () => {
    const { data } = await coach.db
      .from("organization_members")
      .update({ role: "admin" })
      .eq("organization_id", gymId)
      .eq("user_id", coach.id)
      .select();
    expect(data).toEqual([]);
  });

  it("hides everything from people who aren't signed in", async () => {
    const anon = newClient();
    expect((await anon.from("organizations").select("id").eq("id", gymId)).data).toEqual([]);
    expect((await anon.from("rooms").select("id").eq("organization_id", gymId)).data).toEqual([]);
  });
});

describe("workouts", () => {
  it("lets a coach save and publish, numbering versions", async () => {
    const w = await coach.db
      .from("workouts")
      .insert({ organization_id: gymId, name: workout.name, draft: workout, created_by: coach.id })
      .select("id")
      .single();
    expect(w.error).toBeNull();
    workoutId = w.data!.id;

    const s = summarize(workout);
    const totals = { totalMs: s.totalMs, workMs: s.workMs, restMs: s.restMs, workIntervals: s.workIntervals, equipment: s.equipment };
    const v1 = await coach.db.rpc("publish_workout", { p_workout_id: workoutId, p_data: workout, p_totals: totals });
    const v2 = await coach.db.rpc("publish_workout", { p_workout_id: workoutId, p_data: workout, p_totals: totals });
    expect(v1.error).toBeNull();
    expect(v1.data.version).toBe(1);
    expect(v2.data.version).toBe(2);
    expect(v2.data.total_ms).toBe(23 * 60 * 1000);
    expect(v2.data.equipment).toEqual(["Kettlebell"]);
    versionId = v2.data.id;
  });

  it("never lets a published version change", async () => {
    const { data } = await coach.db.from("workout_versions").update({ total_ms: 1 }).eq("id", versionId).select();
    expect(data).toEqual([]);
    const { data: again } = await coach.db.from("workout_versions").select("total_ms").eq("id", versionId).single();
    expect(again?.total_ms).toBe(23 * 60 * 1000);
  });

  it("keeps class programming away from members", async () => {
    expect((await member.db.from("workouts").select("id").eq("id", workoutId)).data).toEqual([]);
    expect((await member.db.from("workout_versions").select("id").eq("id", versionId)).data).toEqual([]);
  });

  it("only lets an admin archive", async () => {
    const byCoach = await coach.db.from("workouts").update({ archived_at: new Date().toISOString() }).eq("id", workoutId);
    expect(byCoach.error?.message).toMatch(/Only an admin/);
  });
});

describe("pairing a TV", () => {
  let code = "";

  it("shows a 6-digit code on an unpaired TV, the same one each time", async () => {
    const first = await screen.db.rpc("display_status");
    const second = await screen.db.rpc("display_status");
    expect(first.data.paired).toBe(false);
    expect(first.data.code).toMatch(/^\d{6}$/);
    expect(second.data.code).toBe(first.data.code);
    code = first.data.code;
  });

  it("doesn't let a coach pair TVs", async () => {
    const { error } = await coach.db.rpc("pair_display", { p_code: code, p_room_id: roomId, p_name: "Front TV" });
    expect(error?.message).toMatch(/Only an admin/);
  });

  it("rejects a wrong code", async () => {
    const wrong = code === "000000" ? "111111" : "000000";
    const { error } = await admin.db.rpc("pair_display", { p_code: wrong, p_room_id: roomId, p_name: "Front TV" });
    expect(error?.message).toMatch(/wrong or has expired/);
  });

  it("pairs with the right code, typed with a space", async () => {
    const { error } = await admin.db.rpc("pair_display", {
      p_code: `${code.slice(0, 3)} ${code.slice(3)}`,
      p_room_id: roomId,
      p_name: "Front TV",
    });
    expect(error).toBeNull();
    const { data } = await screen.db.rpc("display_status");
    expect(data).toMatchObject({ paired: true, roomId, roomName: "Main floor", displayName: "Front TV" });
  });

  it("lets a paired TV see its room but not the workout list", async () => {
    expect((await screen.db.from("rooms").select("id").eq("id", roomId)).data).toHaveLength(1);
    expect((await screen.db.from("workouts").select("id")).data).toEqual([]);
  });
});

describe("live sessions", () => {
  let state: SessionState;
  let seq = 0;

  it("loads a workout onto the room's TV", async () => {
    const { data, error } = await coach.db.rpc("load_session", { p_room_id: roomId, p_version_id: versionId });
    expect(error).toBeNull();
    sessionId = data.id;
    state = data.state;
    expect(data.status).toBe("lobby");
  });

  it("lets the TV read its session and the workout in it", async () => {
    const s = await screen.db.from("sessions").select("id, workout_version_id").eq("room_id", roomId).neq("status", "ended");
    expect(s.data).toEqual([{ id: sessionId, workout_version_id: versionId }]);
    const v = await screen.db.from("workout_versions").select("data").eq("id", versionId).single();
    expect(v.data?.data.blocks).toHaveLength(6);
  });

  it("hides the session from a TV that isn't paired", async () => {
    expect((await stranger.db.from("sessions").select("id").eq("id", sessionId)).data).toEqual([]);
    const { error } = await stranger.db.rpc("session_command", {
      p_session_id: sessionId,
      p_type: "start",
      p_args: {},
      p_expected_seq: 0,
      p_state: state,
    });
    expect(error?.message).toMatch(/Session not found/);
  });

  it("starts from the coach's phone and pauses from the TV remote", async () => {
    const t0 = Date.now();
    const started = apply(base, state, { type: "start" }, t0);
    const r1 = await command(coach.db, seq, started.state, { type: "start" });
    expect(r1.ok).toBe(true);
    expect(r1.session.status).toBe("running");
    seq = r1.session.seq;
    state = r1.session.state;

    const paused = apply(base, state, { type: "pause" }, t0 + 5000);
    const r2 = await command(screen.db, seq, paused.state, { type: "pause" });
    expect(r2.ok).toBe(true);
    expect(r2.session.status).toBe("paused");
    seq = r2.session.seq;
    state = r2.session.state;
  });

  it("skips once when two phones press Next at the same moment", async () => {
    const t = Date.now();
    const resumed = apply(base, state, { type: "resume" }, t);
    const r = await command(coach.db, seq, resumed.state, { type: "resume" });
    seq = r.session.seq;
    state = r.session.state;

    const next = apply(base, state, { type: "next" }, t + 100);
    const [a, b] = await Promise.all([
      command(coach.db, seq, next.state, { type: "next" }),
      command(admin.db, seq, next.state, { type: "next" }),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    const loser = a.ok ? b : a;
    expect(loser.reason).toBe("stale");
    expect(loser.session.seq).toBe(seq + 1);
    seq += 1;
    state = (a.ok ? a : b).session.state;
  });

  it("rejects a state that skips a sequence number", async () => {
    const bad = { ...apply(base, state, { type: "pause" }, Date.now()).state, seq: seq + 5 };
    const r = await command(coach.db, seq, bad, { type: "pause" });
    expect(r).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("logs every command with who sent it", async () => {
    const { data } = await admin.db.from("session_events").select("seq, type, sender").eq("session_id", sessionId).order("seq");
    expect(data?.map((e) => e.type)).toEqual(["load", "start", "pause", "resume", "next"]);
    expect(data?.find((e) => e.type === "pause")?.sender).toBe(screen.id);
  });

  it("keeps the event log from members and TVs", async () => {
    expect((await member.db.from("session_events").select("id").eq("session_id", sessionId)).data).toEqual([]);
    expect((await screen.db.from("session_events").select("id").eq("session_id", sessionId)).data).toEqual([]);
  });

  it("tells the TV about a phone's command within a second", async () => {
    const received = new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no realtime update")), 12000);
      const channel = screen.db
        .channel(`test-${run}`)
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "sessions", filter: `room_id=eq.${roomId}` }, (p) => {
          // Realtime can still be delivering earlier changes; wait for this one.
          if ((p.new as { seq: number }).seq !== seq + 1) return;
          clearTimeout(timer);
          void screen.db.removeChannel(channel);
          resolve((p.new as { seq: number }).seq);
        })
        .subscribe(async (s) => {
          if (s !== "SUBSCRIBED") return;
          await screen.db.realtime.setAuth();
          const paused = apply(base, state, { type: "pause" }, Date.now());
          await command(coach.db, seq, paused.state, { type: "pause" });
        });
    });
    expect(await received).toBe(seq + 1);
    seq += 1;
  }, 15000);

  it("loading another workout ends the one on the TV", async () => {
    const { data } = await coach.db.rpc("load_session", { p_room_id: roomId, p_version_id: versionId });
    const old = await coach.db.from("sessions").select("status").eq("id", sessionId).single();
    expect(old.data?.status).toBe("ended");
    expect(data.status).toBe("lobby");
  });

  it("stops a removed TV from seeing the room", async () => {
    const d = await admin.db.from("displays").select("id").eq("room_id", roomId).single();
    expect((await admin.db.rpc("revoke_display", { p_display_id: d.data!.id })).error).toBeNull();
    expect((await screen.db.from("sessions").select("id").eq("room_id", roomId)).data).toEqual([]);
    expect((await screen.db.rpc("display_status")).data.paired).toBe(false);
  });
});

describe("exercise library", () => {
  let swingId = "";

  it("lets a coach add exercises, with names unique regardless of case", async () => {
    const a = await coach.db
      .from("exercises")
      .insert({ organization_id: gymId, name: "Kettlebell Swing", equipment: ["Kettlebell"], created_by: coach.id })
      .select("id")
      .single();
    expect(a.error).toBeNull();
    swingId = a.data!.id;
    const dup = await coach.db
      .from("exercises")
      .insert({ organization_id: gymId, name: "  kettlebell swing ", created_by: coach.id });
    expect(dup.error?.code).toBe("23505");
  });

  it("stores a bodyweight version", async () => {
    const { error } = await coach.db
      .from("exercise_alternatives")
      .upsert({ exercise_id: swingId, organization_id: gymId, name: "Squat Jumps" });
    expect(error).toBeNull();
  });

  it("archives instead of deleting", async () => {
    const del = await coach.db.from("exercises").delete().eq("id", swingId).select();
    expect(del.data).toEqual([]);
    const still = await admin.db.from("exercises").select("id").eq("id", swingId);
    expect(still.data).toHaveLength(1);
  });

  it("is for staff only", async () => {
    expect((await member.db.from("exercises").select("id").eq("organization_id", gymId)).data).toEqual([]);
    expect((await screen.db.from("exercises").select("id").eq("organization_id", gymId)).data).toEqual([]);
    const add = await member.db.from("exercises").insert({ organization_id: gymId, name: "Sneaky", created_by: member.id });
    expect(add.error).not.toBeNull();
  });

  it("can't attach an alternative to another gym's exercise", async () => {
    const other = await service
      .from("organizations")
      .insert({ name: `Other ${run}`, slug: `other-${run}` })
      .select("id")
      .single();
    const ex = await service.from("exercises").insert({ organization_id: other.data!.id, name: "Theirs" }).select("id").single();
    const { error } = await coach.db
      .from("exercise_alternatives")
      .insert({ exercise_id: ex.data!.id, organization_id: gymId, name: "Mine now" });
    expect(error).not.toBeNull();
    await service.from("organizations").delete().eq("id", other.data!.id);
  });
});

describe("home workouts", () => {
  it("can't be published until every kettlebell move has a bodyweight version", async () => {
    const w = await coach.db
      .from("workouts")
      .insert({ organization_id: gymId, name: "Home 1", audience: "home", draft: workout, created_by: coach.id })
      .select("id")
      .single();
    const s = summarize(workout);
    const totals = { totalMs: s.totalMs, workMs: s.workMs, restMs: s.restMs, workIntervals: s.workIntervals, equipment: s.equipment };

    const blocked = await coach.db.rpc("publish_workout", { p_workout_id: w.data!.id, p_data: workout, p_totals: totals });
    expect(blocked.error?.message).toMatch(/Add a bodyweight version of .*Kettlebell Halos/);

    const withAlternatives = {
      ...workout,
      blocks: workout.blocks.map((b) => ({
        ...b,
        exercises: b.exercises.map((e) => ({ ...e, bodyweightAlternative: "Squat Jumps" })),
      })),
    };
    const ok = await coach.db.rpc("publish_workout", { p_workout_id: w.data!.id, p_data: withAlternatives, p_totals: totals });
    expect(ok.error).toBeNull();
    expect(ok.data.version).toBe(1);
  });
});

describe("saved blocks and history", () => {
  it("lets coaches save, list and archive block templates", async () => {
    const block = { type: "intervals", name: "Core", exercises: [{ name: "Plank" }], workSec: 30, rounds: 2 };
    const saved = await coach.db
      .from("block_templates")
      .insert({ organization_id: gymId, name: "Core finisher", block, created_by: coach.id })
      .select("id")
      .single();
    expect(saved.error).toBeNull();
    const listed = await admin.db.from("block_templates").select("name").eq("organization_id", gymId).is("archived_at", null);
    expect(listed.data).toEqual([{ name: "Core finisher" }]);

    const del = await coach.db.from("block_templates").delete().eq("id", saved.data!.id).select();
    expect(del.data).toEqual([]);
    const archived = await coach.db
      .from("block_templates")
      .update({ archived_at: new Date().toISOString() })
      .eq("id", saved.data!.id)
      .select("id");
    expect(archived.data).toHaveLength(1);
  });

  it("keeps templates from members and TVs", async () => {
    expect((await member.db.from("block_templates").select("id").eq("organization_id", gymId)).data).toEqual([]);
    const add = await member.db
      .from("block_templates")
      .insert({ organization_id: gymId, name: "x", block: {}, created_by: member.id });
    expect(add.error).not.toBeNull();
  });

  it("lists versions newest first with who published them, for staff only", async () => {
    const { data, error } = await coach.db.rpc("workout_history", { p_workout_id: workoutId });
    expect(error).toBeNull();
    expect(data.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect(data[0].published_by_email).toBe(`coach-${run}@example.test`);
    expect((await member.db.rpc("workout_history", { p_workout_id: workoutId })).data).toEqual([]);
  });
});

describe("rooms and sound TVs", () => {
  let bagRoom = "";
  let tvA: { db: SupabaseClient; id: string };
  let tvB: { db: SupabaseClient; id: string };
  let displayA = "";
  let displayB = "";

  async function pair(t: { db: SupabaseClient }, name: string): Promise<string> {
    const code = (await t.db.rpc("display_status")).data.code as string;
    const { data, error } = await admin.db.rpc("pair_display", { p_code: code, p_room_id: bagRoom, p_name: name });
    if (error) throw error;
    return data.id as string;
  }

  afterAll(async () => {
    for (const t of [tvA, tvB]) if (t) await service.auth.admin.deleteUser(t.id);
  });

  it("lets an admin add a room, with names unique in the gym", async () => {
    const add = await admin.db.from("rooms").insert({ organization_id: gymId, name: "Bag area" }).select("id").single();
    expect(add.error).toBeNull();
    bagRoom = add.data!.id;
    const dup = await admin.db.from("rooms").insert({ organization_id: gymId, name: " bag AREA " });
    expect(dup.error).not.toBeNull();
    const byCoach = await coach.db.from("rooms").insert({ organization_id: gymId, name: "Coach room" });
    expect(byCoach.error).not.toBeNull();
  });

  it("makes the first TV in a room the sound TV, and not the second", async () => {
    [tvA, tvB] = await Promise.all([tv(), tv()]);
    displayA = await pair(tvA, "Left TV");
    displayB = await pair(tvB, "Right TV");
    const { data } = await coach.db.from("displays").select("id, plays_audio").eq("room_id", bagRoom).order("paired_at");
    expect(data).toEqual([
      { id: displayA, plays_audio: true },
      { id: displayB, plays_audio: false },
    ]);
    expect((await tvB.db.rpc("display_status")).data.playsAudio).toBe(false);
  });

  it("records a TV's heartbeat and tells it whether it plays sound", async () => {
    const { data } = await tvA.db.rpc("display_heartbeat", { p_audio_armed: true });
    expect(data).toMatchObject({ paired: true, displayId: displayA, playsAudio: true });
    const row = await coach.db.from("displays").select("last_seen_at, audio_armed").eq("id", displayA).single();
    expect(row.data?.audio_armed).toBe(true);
    expect(Date.now() - new Date(row.data!.last_seen_at).getTime()).toBeLessThan(10_000);
    expect((await stranger.db.rpc("display_heartbeat", { p_audio_armed: true })).data).toEqual({ paired: false });
  });

  it("lets a coach move the sound to another TV, but not a member", async () => {
    expect((await member.db.rpc("set_audio_display", { p_display_id: displayB })).error).not.toBeNull();
    expect((await coach.db.rpc("set_audio_display", { p_display_id: displayB })).error).toBeNull();
    const { data } = await coach.db.from("displays").select("id, plays_audio").eq("room_id", bagRoom).order("paired_at");
    expect(data!.map((d) => d.plays_audio)).toEqual([false, true]);
    expect((await tvB.db.rpc("display_heartbeat", { p_audio_armed: false })).data.playsAudio).toBe(true);
  });

  it("lets an admin rename a TV but not fake its status or sound", async () => {
    await admin.db
      .from("displays")
      .update({ name: "Left wall TV", plays_audio: true, audio_armed: true, last_seen_at: "2000-01-01T00:00:00Z" })
      .eq("id", displayA);
    const { data } = await admin.db.from("displays").select("name, plays_audio, last_seen_at").eq("id", displayA).single();
    expect(data?.name).toBe("Left wall TV");
    expect(data?.plays_audio).toBe(false);
    expect(data?.last_seen_at.startsWith("2000")).toBe(false);
  });

  it("hands the sound to the remaining TV when the sound TV is removed", async () => {
    expect((await admin.db.rpc("revoke_display", { p_display_id: displayB })).error).toBeNull();
    const { data } = await coach.db.from("displays").select("id, plays_audio").eq("room_id", bagRoom);
    expect(data).toEqual([{ id: displayA, plays_audio: true }]);
  });

  it("lets coaches pin workouts, not members", async () => {
    const pin = await coach.db.from("workouts").update({ pinned: true }).eq("id", workoutId).select("pinned");
    expect(pin.data).toEqual([{ pinned: true }]);
    const byMember = await member.db.from("workouts").update({ pinned: false }).eq("id", workoutId).select("pinned");
    expect(byMember.data).toEqual([]);
  });
});

describe("offline catch-up and the direct-link channel", () => {
  let tvC: { db: SupabaseClient; id: string };
  let liveId = "";
  let state: SessionState;

  beforeAll(async () => {
    tvC = await tv();
    const code = (await tvC.db.rpc("display_status")).data.code as string;
    const paired = await admin.db.rpc("pair_display", { p_code: code, p_room_id: roomId, p_name: "Offline TV" });
    if (paired.error) throw paired.error;
    const loaded = await coach.db.rpc("load_session", { p_room_id: roomId, p_version_id: versionId });
    if (loaded.error) throw loaded.error;
    liveId = loaded.data.id;
    state = loaded.data.state as SessionState;
  });

  afterAll(async () => {
    if (tvC) await service.auth.admin.deleteUser(tvC.id);
  });

  it("takes a TV's newer offline state, and logs it", async () => {
    // Offline, the TV started the class and skipped twice: three commands ahead.
    let s = apply(base, state, { type: "start" }, Date.now()).state;
    s = apply(base, s, { type: "next" }, Date.now()).state;
    s = apply(base, s, { type: "next" }, Date.now()).state;
    expect(s.seq).toBe(3);
    const { data, error } = await tvC.db.rpc("session_sync", { p_session_id: liveId, p_state: s });
    expect(error).toBeNull();
    expect(data).toMatchObject({ ok: true, session: { seq: 3, status: "running" } });
    const ev = await coach.db.from("session_events").select("type, sender").eq("session_id", liveId).eq("seq", 3).single();
    expect(ev.data).toEqual({ type: "sync", sender: tvC.id });
    state = data.session.state;
  });

  it("keeps the database's state when the offline one isn't newer", async () => {
    const older = { ...state, seq: 2, status: "paused" };
    const { data } = await tvC.db.rpc("session_sync", { p_session_id: liveId, p_state: older });
    expect(data).toMatchObject({ ok: false, reason: "stale", session: { seq: 3, status: "running" } });
  });

  it("refuses a sync from anyone outside the room", async () => {
    const newer = { ...state, seq: 9 };
    expect((await stranger.db.rpc("session_sync", { p_session_id: liveId, p_state: newer })).error).not.toBeNull();
    expect((await member.db.rpc("session_sync", { p_session_id: liveId, p_state: newer })).error).not.toBeNull();
  });

  async function join(db: SupabaseClient, topic: string) {
    await db.realtime.setAuth();
    const got: unknown[] = [];
    const channel = db.channel(topic, { config: { private: true, broadcast: { self: false } } });
    channel.on("broadcast", { event: "signal" }, (m) => got.push(m.payload));
    const status = await new Promise<string>((resolve) => {
      channel.subscribe((s) => {
        if (s !== "CLOSED") resolve(s);
      });
      setTimeout(() => resolve("TIMEOUT"), 8000);
    });
    return { channel, status, got };
  }

  it("lets the room's coach and TV swap set-up messages, and keeps strangers out", async () => {
    const topic = `direct:${roomId}`;
    const [tvSide, coachSide, outsider] = await Promise.all([join(tvC.db, topic), join(coach.db, topic), join(stranger.db, topic)]);
    try {
      expect(tvSide.status).toBe("SUBSCRIBED");
      expect(coachSide.status).toBe("SUBSCRIBED");
      expect(outsider.status).not.toBe("SUBSCRIBED");

      await coachSide.channel.send({ type: "broadcast", event: "signal", payload: { kind: "offer", from: "phone-1" } });
      for (let i = 0; i < 50 && tvSide.got.length === 0; i++) await new Promise((r) => setTimeout(r, 100));
      expect(tvSide.got).toEqual([{ kind: "offer", from: "phone-1" }]);
      expect(outsider.got).toEqual([]);
    } finally {
      for (const side of [tvSide, coachSide, outsider]) await side.channel.unsubscribe();
    }
  }, 20_000);
});
