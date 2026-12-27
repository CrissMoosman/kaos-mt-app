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

  it("only lets the gym's named admin email set it up", async () => {
    const g = await service
      .from("organizations")
      .insert({ name: `Locked gym ${run}`, slug: `locked-${run}`, settings: { allow_bootstrap: true, admin_email: ` Member-${run}@Example.test ` } })
      .select("id")
      .single();
    if (g.error) throw g.error;
    try {
      const listed = async (db: SupabaseClient) => ((await db.rpc("bootstrap_gyms")).data ?? []).some((x: { id: string }) => x.id === g.data.id);
      expect(await listed(coach.db)).toBe(false);
      expect((await coach.db.rpc("claim_first_admin", { p_org: g.data.id })).data).toBe(false);
      // Case and spaces don't matter.
      expect(await listed(member.db)).toBe(true);
      expect((await member.db.rpc("claim_first_admin", { p_org: g.data.id })).data).toBe(true);
      expect(await listed(member.db)).toBe(false);
    } finally {
      await service.from("organizations").delete().eq("id", g.data.id);
    }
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

describe("members: GymDesk roster, waiver and access", () => {
  let joiner: { db: SupabaseClient; id: string };
  let unknown: { db: SupabaseClient; id: string };
  let lapsed: { db: SupabaseClient; id: string };
  let leaver: { db: SupabaseClient; id: string };
  const email = (name: string) => `${name}-${run}@example.test`;
  let waiver1 = "";
  let waiver2 = "";

  beforeAll(async () => {
    [joiner, unknown, lapsed, leaver] = await Promise.all([person("joiner"), person("unknown"), person("lapsed"), person("leaver")]);
  });
  afterAll(async () => {
    for (const p of [joiner, unknown, lapsed, leaver]) if (p) await service.auth.admin.deleteUser(p.id).catch(() => undefined);
  });

  const roster = (active: { joiner?: boolean; leaver?: boolean } = {}) => [
    { id: "gd-joiner", email: email("joiner").toUpperCase(), name: "Jo Iner", plan: "Remote", active: active.joiner ?? true },
    { id: "gd-lapsed", email: email("lapsed"), name: "Lapsed Member", plan: "Remote", active: false },
    { id: "gd-leaver", email: email("leaver"), name: "Lee Ver", plan: "Remote", active: active.leaver ?? true },
    { id: "", email: "no-id@example.test", active: true },
  ];
  const appStatus = async (db: SupabaseClient) => {
    const { data, error } = await db.rpc("member_app_status", { p_org: gymId });
    if (error) throw error;
    return data as { access: string; waiver: { id: string; version: number } | null; waiverAccepted: boolean };
  };
  const library = (db: SupabaseClient) => db.rpc("home_library", { p_org: gymId });

  it("syncs the roster from the server or the gym's staff, nobody else", async () => {
    const r = await service.rpc("apply_gymdesk_roster", { p_org: gymId, p_members: roster(), p_full: true });
    expect(r.error).toBeNull();
    expect(r.data).toMatchObject({ received: 3, active: 2, removed: 0 });
    expect((await coach.db.rpc("apply_gymdesk_roster", { p_org: gymId, p_members: roster(), p_full: true })).error).toBeNull();
    expect((await member.db.rpc("apply_gymdesk_roster", { p_org: gymId, p_members: [] })).error).not.toBeNull();
    expect((await stranger.db.rpc("apply_gymdesk_roster", { p_org: gymId, p_members: [] })).error).not.toBeNull();
    expect((await member.db.from("gymdesk_roster").select("email").eq("organization_id", gymId)).data).toEqual([]);
  });

  it("lets an active GymDesk member in by email, and nobody else", async () => {
    expect(await appStatus(joiner.db)).toMatchObject({ access: "member", waiver: null, waiverAccepted: false });
    expect((await appStatus(unknown.db)).access).toBe("not_found");
    expect((await appStatus(lapsed.db)).access).toBe("removed");
    expect((await appStatus(coach.db)).access).toBe("staff");
    expect((await screen.db.rpc("member_app_status", { p_org: gymId })).error).not.toBeNull();
    const row = await service.from("organization_members").select("role, status, gymdesk_member_id").eq("user_id", joiner.id).single();
    expect(row.data).toEqual({ role: "member", status: "active", gymdesk_member_id: "gd-joiner" });
  });

  it("keeps every workout closed until the waiver is accepted (acceptance test 20)", async () => {
    expect((await library(joiner.db)).error?.message).toMatch(/waiver/);
    expect((await joiner.db.from("workout_versions").select("id").eq("organization_id", gymId)).data).toEqual([]);

    expect((await coach.db.rpc("publish_waiver", { p_org: gymId, p_title: "Waiver", p_body: "Train at your own risk." })).error).not.toBeNull();
    const w = await admin.db.rpc("publish_waiver", { p_org: gymId, p_title: "KAOSMT waiver", p_body: "Train at your own risk." });
    expect(w.error).toBeNull();
    waiver1 = w.data.id;
    expect(await appStatus(joiner.db)).toMatchObject({ waiver: { id: waiver1, version: 1 }, waiverAccepted: false });

    const tooShort = await joiner.db.rpc("accept_waiver", { p_waiver_id: waiver1, p_typed_name: " J ", p_device: "test", p_age_confirmed: true });
    expect(tooShort.error?.message).toMatch(/full name/);
    // The 18+ confirmation is required, and recorded.
    for (const age of [undefined, false]) {
      const minor = await joiner.db.rpc("accept_waiver", { p_waiver_id: waiver1, p_typed_name: "Jo Iner", p_device: "test", p_age_confirmed: age });
      expect(minor.error?.message).toMatch(/at least 18/);
    }
    const first = await joiner.db.rpc("accept_waiver", { p_waiver_id: waiver1, p_typed_name: "Jo Iner", p_device: "test", p_age_confirmed: true });
    expect(first.error).toBeNull();
    const again = await joiner.db.rpc("accept_waiver", { p_waiver_id: waiver1, p_typed_name: "Jo Iner", p_device: "test", p_age_confirmed: true });
    expect(again.data.id).toBe(first.data.id);
    expect(first.data.age_confirmed).toBe(true);
    const count = await service.from("waiver_acceptances").select("id", { count: "exact", head: true }).eq("user_id", joiner.id);
    expect(count.count).toBe(1);

    const lib = await library(joiner.db);
    expect(lib.error).toBeNull();
    expect((lib.data as { data: { name: string } }[]).map((v) => v.data.name)).toContain(workout.name);
    expect((await joiner.db.from("workout_versions").select("id").eq("organization_id", gymId)).data!.length).toBeGreaterThan(0);
  });

  it("blocks everyone again when a new waiver version is published", async () => {
    const w = await admin.db.rpc("publish_waiver", { p_org: gymId, p_title: "KAOSMT waiver", p_body: "Version two." });
    waiver2 = w.data.id;
    expect(w.data.version).toBe(2);
    expect((await library(joiner.db)).error).not.toBeNull();
    const old = await joiner.db.rpc("accept_waiver", { p_waiver_id: waiver1, p_typed_name: "Jo Iner", p_device: "test", p_age_confirmed: true });
    expect(old.error?.message).toMatch(/newer waiver/);
    expect((await joiner.db.rpc("accept_waiver", { p_waiver_id: waiver2, p_typed_name: "Jo Iner", p_device: "test", p_age_confirmed: true })).error).toBeNull();
    expect((await library(joiner.db)).error).toBeNull();
  });

  it("never edits or deletes waivers or acceptances", async () => {
    expect((await service.from("waivers").update({ body: "changed" }).eq("id", waiver1)).error?.message).toMatch(/can't be edited/);
    expect((await service.from("waiver_acceptances").delete().eq("user_id", joiner.id)).error?.message).toMatch(/can't be edited/);
    const mine = await joiner.db.from("waiver_acceptances").update({ typed_name: "Someone Else" }).eq("user_id", joiner.id).select("id");
    expect(mine.data).toEqual([]);
  });

  it("keeps an acceptance when the account is deleted", async () => {
    expect((await appStatus(leaver.db)).access).toBe("member");
    const a = await leaver.db.rpc("accept_waiver", { p_waiver_id: waiver2, p_typed_name: "Lee Ver", p_device: "test", p_age_confirmed: true });
    expect(a.error).toBeNull();
    expect((await service.auth.admin.deleteUser(leaver.id)).error).toBeNull();
    const kept = await service.from("waiver_acceptances").select("user_id, email, typed_name").eq("id", a.data.id).single();
    expect(kept.data).toEqual({ user_id: null, email: email("leaver"), typed_name: "Lee Ver" });
  });

  it("lets a member read only their own records (acceptance test 14)", async () => {
    await member.db.rpc("accept_waiver", { p_waiver_id: waiver2, p_typed_name: "Mem Ber", p_device: "test", p_age_confirmed: true });
    const seen = await joiner.db.from("waiver_acceptances").select("user_id").eq("organization_id", gymId);
    expect(new Set(seen.data!.map((r) => r.user_id))).toEqual(new Set([joiner.id]));
    expect((await admin.db.from("waiver_acceptances").select("id").eq("organization_id", gymId)).data!.length).toBeGreaterThanOrEqual(3);

    expect((await joiner.db.from("workouts").select("id").eq("organization_id", gymId)).data).toEqual([]);
    expect((await joiner.db.from("workout_versions").select("id").eq("id", versionId)).data).toEqual([]);
    expect((await joiner.db.from("sessions").select("id").eq("organization_id", gymId)).data).toEqual([]);
    expect((await joiner.db.from("session_events").select("id").eq("organization_id", gymId)).data).toEqual([]);
    expect((await joiner.db.from("organization_members").select("user_id").eq("organization_id", gymId)).data).toEqual([
      { user_id: joiner.id },
    ]);
    const cmd = await joiner.db.rpc("session_command", {
      p_session_id: sessionId, p_type: "pause", p_args: {}, p_expected_seq: 0, p_state: {},
    });
    expect(cmd.error).not.toBeNull();
    expect((await joiner.db.rpc("member_list", { p_org: gymId })).error).not.toBeNull();
  });

  it("removes access at the next sync when GymDesk says so, and restores it (acceptance test 17)", async () => {
    const drop = await service.rpc("apply_gymdesk_roster", {
      p_org: gymId, p_members: roster().filter((m) => m.id !== "gd-joiner"), p_full: true,
    });
    expect(drop.data).toMatchObject({ removed: 1 });
    expect((await appStatus(joiner.db)).access).toBe("removed");
    expect((await library(joiner.db)).error).not.toBeNull();

    const back = await service.rpc("apply_gymdesk_roster", { p_org: gymId, p_members: roster(), p_full: true });
    expect(back.data).toMatchObject({ restored: 1 });
    expect((await library(joiner.db)).error).toBeNull();
  });

  it("lets staff pause a member by hand, effective on their next request", async () => {
    expect((await joiner.db.rpc("set_member_paused", { p_org: gymId, p_user_id: member.id, p_paused: true })).error).not.toBeNull();
    expect((await coach.db.rpc("set_member_paused", { p_org: gymId, p_user_id: joiner.id, p_paused: true })).data).toBe("paused");
    expect((await appStatus(joiner.db)).access).toBe("paused");
    expect((await library(joiner.db)).error).not.toBeNull();
    // A sync doesn't undo a coach's pause.
    await service.rpc("apply_gymdesk_roster", { p_org: gymId, p_members: roster(), p_full: true });
    expect((await appStatus(joiner.db)).access).toBe("paused");
    expect((await coach.db.rpc("set_member_paused", { p_org: gymId, p_user_id: joiner.id, p_paused: false })).data).toBe("active");
    expect((await library(joiner.db)).error).toBeNull();
    expect((await coach.db.rpc("set_member_paused", { p_org: gymId, p_user_id: coach.id, p_paused: true })).error).not.toBeNull();
  });

  it("shows staff the member list with waiver status", async () => {
    const list = await coach.db.rpc("member_list", { p_org: gymId });
    expect(list.error).toBeNull();
    const rows = list.data as { email: string; status: string; waiver_version: number | null; gymdesk_active: boolean | null }[];
    expect(rows.find((r) => r.email === email("joiner"))).toMatchObject({ status: "active", waiver_version: 2, gymdesk_active: true });
    expect(rows.find((r) => r.email === email("lapsed"))).toMatchObject({ status: "not signed in", gymdesk_active: false });
  });

  it("lets staff add a member by hand, whom GymDesk syncs leave alone", async () => {
    const hand = await person("handadded");
    try {
      const add = (db: SupabaseClient, e: string, name?: string) =>
        db.rpc("add_manual_member", { p_org: gymId, p_email: e, p_name: name ?? null, p_plan: "Remote trial" });
      // Only staff, and only a real email.
      expect((await add(member.db, email("handadded"))).error).not.toBeNull();
      expect((await add(stranger.db, email("handadded"))).error).not.toBeNull();
      expect((await add(coach.db, "not-an-email")).error).not.toBeNull();
      expect((await appStatus(hand.db)).access).toBe("not_found");

      expect((await add(coach.db, `  ${email("handadded").toUpperCase()} `, "Hand Added")).data).toEqual({ status: "added" });
      expect((await add(coach.db, email("handadded"))).data).toEqual({ status: "updated" });
      // Someone already active in GymDesk needs no manual entry.
      expect((await add(coach.db, email("leaver"))).data).toEqual({ status: "already_in_gymdesk" });

      // Listed before they sign in, then they get in like any member.
      const listed = async () =>
        ((await coach.db.rpc("member_list", { p_org: gymId })).data as { email: string; source: string | null; status: string; full_name: string | null; gymdesk_active: boolean }[]).find(
          (r) => r.email === email("handadded"),
        );
      expect(await listed()).toMatchObject({ source: "manual", status: "not signed in", full_name: "Hand Added", gymdesk_active: true });
      expect((await appStatus(hand.db)).access).toBe("member");
      expect(await listed()).toMatchObject({ source: "manual", status: "active" });

      // A full GymDesk sync doesn't remove them, nor can a sync overwrite the entry.
      const sync = await service.rpc("apply_gymdesk_roster", {
        p_org: gymId,
        p_members: [...roster(), { id: `manual:${email("handadded")}`, email: email("handadded"), active: false }],
        p_full: true,
      });
      expect(sync.error).toBeNull();
      expect((await appStatus(hand.db)).access).toBe("member");

      // Staff turn their access off and on.
      const set = (db: SupabaseClient, active: boolean) =>
        db.rpc("set_manual_member_active", { p_org: gymId, p_email: email("handadded"), p_active: active });
      expect((await set(member.db, false)).error).not.toBeNull();
      expect((await coach.db.rpc("set_manual_member_active", { p_org: gymId, p_email: email("joiner"), p_active: false })).error).not.toBeNull();
      expect((await set(coach.db, false)).error).toBeNull();
      expect((await appStatus(hand.db)).access).toBe("removed");
      expect(await listed()).toMatchObject({ status: "removed", gymdesk_active: false });
      expect((await set(coach.db, true)).error).toBeNull();
      expect((await appStatus(hand.db)).access).toBe("member");
    } finally {
      await service.auth.admin.deleteUser(hand.id).catch(() => undefined);
      await service.from("gymdesk_roster").delete().eq("organization_id", gymId).eq("source", "manual");
    }
  });

  it("takes single-member events from the sync endpoint without touching anyone else", async () => {
    const { POST } = await import("../app/api/gymdesk/sync/route");
    const saved = { ...process.env };
    process.env.GYMDESK_SYNC_SECRET = `test-secret-${run}-0123456789abcdef`;
    process.env.NEXT_PUBLIC_SUPABASE_URL = status.API_URL;
    process.env.SUPABASE_SERVICE_ROLE_KEY = status.SERVICE_ROLE_KEY;
    const gym = "00000000-0000-4000-8000-000000000001";
    const before = await service.from("gymdesk_roster").select("gymdesk_member_id", { count: "exact", head: true }).eq("organization_id", gym).eq("active", true);
    try {
      const res = await POST(
        new Request("http://localhost/api/gymdesk/sync", {
          method: "POST",
          headers: { authorization: `Bearer ${process.env.GYMDESK_SYNC_SECRET}` },
          body: JSON.stringify({ member: { id: `evt-${run}`, email: email("event"), name: "Ev Ent", status: "Active" } }),
        }),
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ received: 1, full: false, removed: 0 });
      const row = await service.from("gymdesk_roster").select("email, active").eq("organization_id", gym).eq("gymdesk_member_id", `evt-${run}`).single();
      expect(row.data).toEqual({ email: email("event"), active: true });
      const after = await service.from("gymdesk_roster").select("gymdesk_member_id", { count: "exact", head: true }).eq("organization_id", gym).eq("active", true);
      expect(after.count).toBe((before.count ?? 0) + 1);
    } finally {
      await service.from("gymdesk_roster").delete().eq("organization_id", gym).eq("gymdesk_member_id", `evt-${run}`);
      process.env = saved;
    }
  });

  it("lets only admins make a test member account with a password, never over a real account", async () => {
    const { POST } = await import("../app/api/admin/test-member/route");
    const saved = { ...process.env };
    process.env.NEXT_PUBLIC_SUPABASE_URL = status.API_URL;
    process.env.SUPABASE_SERVICE_ROLE_KEY = status.SERVICE_ROLE_KEY;
    const gym = "00000000-0000-4000-8000-000000000001";
    const boss = await person("testadmin");
    const real = await person("realperson");
    const testEmail = email("testmember");
    const pw1 = `First-${run}-pass`;
    const pw2 = `Second-${run}-pass`;
    let testId: string | undefined;
    const call = async (db: SupabaseClient | null, body: object) => {
      const token = db ? (await db.auth.getSession()).data.session?.access_token : undefined;
      return POST(
        new Request("http://localhost/api/admin/test-member", {
          method: "POST",
          headers: token ? { authorization: `Bearer ${token}` } : {},
          body: JSON.stringify(body),
        }),
      );
    };
    const signIn = async (password: string) => {
      const db = newClient();
      const r = await db.auth.signInWithPassword({ email: testEmail, password });
      return { db, error: r.error, id: r.data.user?.id };
    };
    try {
      await service.from("organization_members").insert({ organization_id: gym, user_id: boss.id, role: "admin", status: "active" });
      await service.from("organization_members").insert({ organization_id: gym, user_id: real.id, role: "coach", status: "active" });

      // Nobody signed in, coaches and bad input are turned away.
      expect((await call(null, { email: testEmail, password: pw1 })).status).toBe(401);
      expect((await call(real.db, { email: testEmail, password: pw1 })).status).toBe(403);
      expect((await call(boss.db, { email: "nope", password: pw1 })).status).toBe(400);
      expect((await call(boss.db, { email: testEmail, password: "short" })).status).toBe(400);

      // Made, confirmed and a member: signs in and gets into the member app.
      const made = await call(boss.db, { email: testEmail.toUpperCase(), password: pw1, name: "Tess Member" });
      expect(made.status).toBe(200);
      expect(await made.json()).toEqual({ status: "created", email: testEmail });
      const first = await signIn(pw1);
      expect(first.error).toBeNull();
      testId = first.id;
      expect((await first.db.rpc("member_app_status", { p_org: gym })).data).toMatchObject({ access: "member", name: "Tess Member" });

      // Again: a new password; the old one stops working.
      const again = await call(boss.db, { email: testEmail, password: pw2 });
      expect(await again.json()).toEqual({ status: "updated", email: testEmail });
      expect((await signIn(pw1)).error).not.toBeNull();
      expect((await signIn(pw2)).error).toBeNull();

      // A real account's password can't be changed this way.
      const takeover = await call(boss.db, { email: email("realperson"), password: pw2 });
      expect(takeover.status).toBe(409);
      expect((await service.from("organization_members").select("role").eq("organization_id", gym).eq("user_id", real.id).single()).data).toEqual({ role: "coach" });
    } finally {
      if (testId) await service.auth.admin.deleteUser(testId).catch(() => undefined);
      await service.from("gymdesk_roster").delete().eq("organization_id", gym).eq("gymdesk_member_id", `manual:${testEmail}`);
      await service.auth.admin.deleteUser(boss.id).catch(() => undefined);
      await service.auth.admin.deleteUser(real.id).catch(() => undefined);
      process.env = saved;
    }
  });

  it("still lets a whole gym be deleted, waivers included", async () => {
    const g = await service.from("organizations").insert({ name: `Gone ${run}`, slug: `gone-${run}` }).select("id").single();
    const w = await service.from("waivers").insert({ organization_id: g.data!.id, version: 1, title: "W", body: "B" }).select("id").single();
    expect(w.error).toBeNull();
    expect((await service.from("organizations").delete().eq("id", g.data!.id)).error).toBeNull();
  });
});

describe("member training: clips, history and leaving", () => {
  let trainee: { db: SupabaseClient; id: string };
  let outsider: { db: SupabaseClient; id: string };
  let homeVersionId = "";
  let waiverId = "";
  const clipPath = () => `${gymId}/halos-${run}.mp4`;
  const altPath = () => `${gymId}/squat-jumps-${run}.mp4`;
  const now = Date.now();
  const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
  const record = (db: SupabaseClient, clientId: string, version = homeVersionId, patch: Record<string, unknown> = {}) =>
    db.rpc("record_completion", {
      p_client_id: clientId,
      p_version_id: version,
      p_started_at: iso(30 * 60_000),
      p_finished_at: iso(5 * 60_000),
      p_active_ms: 23 * 60_000,
      p_completed: true,
      p_no_kettlebell: true,
      ...patch,
    });

  beforeAll(async () => {
    [trainee, outsider] = await Promise.all([person("trainee"), person("outsider")]);
    await service.rpc("apply_gymdesk_roster", {
      p_org: gymId,
      p_members: [{ id: `gd-trainee-${run}`, email: `trainee-${run}@example.test`, name: "Tra Inee", active: true }],
      p_full: false,
    });
    const s = await trainee.db.rpc("member_app_status", { p_org: gymId });
    waiverId = s.data.waiver.id;
    const a = await trainee.db.rpc("accept_waiver", { p_waiver_id: waiverId, p_typed_name: "Tra Inee", p_device: "test", p_age_confirmed: true });
    if (a.error) throw a.error;
    const lib = await trainee.db.rpc("home_library", { p_org: gymId });
    homeVersionId = (lib.data as { id: string }[])[0]!.id;
  });
  afterAll(async () => {
    await service.storage.from("exercise-clips").remove([clipPath(), altPath()]);
    for (const p of [trainee, outsider]) if (p) await service.auth.admin.deleteUser(p.id).catch(() => undefined);
  });

  it("lets staff upload clips, members with a signed waiver watch them, nobody else", async () => {
    const clip = new Blob([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], { type: "video/mp4" });
    expect((await trainee.db.storage.from("exercise-clips").upload(`${gymId}/sneaky-${run}.mp4`, clip)).error).not.toBeNull();
    expect((await coach.db.storage.from("exercise-clips").upload(clipPath(), clip)).error).toBeNull();
    expect((await coach.db.storage.from("exercise-clips").upload(altPath(), clip)).error).toBeNull();

    const ex = await coach.db
      .from("exercises")
      .insert({ organization_id: gymId, name: "Kettlebell Halos", equipment: ["Kettlebell"], created_by: coach.id, clip_path: clipPath() })
      .select("id")
      .single();
    expect(ex.error).toBeNull();
    const alt = await coach.db
      .from("exercise_alternatives")
      .insert({ exercise_id: ex.data!.id, organization_id: gymId, name: "Squat Jumps", clip_path: altPath() });
    expect(alt.error).toBeNull();

    const clips = await trainee.db.rpc("workout_clips", { p_version_id: homeVersionId });
    expect(clips.error).toBeNull();
    expect(clips.data).toMatchObject({ "kettlebell halos": clipPath(), "squat jumps": altPath() });
    expect((await trainee.db.storage.from("exercise-clips").download(clipPath())).error).toBeNull();

    expect((await outsider.db.storage.from("exercise-clips").download(clipPath())).error).not.toBeNull();
    expect((await outsider.db.rpc("workout_clips", { p_version_id: homeVersionId })).error).not.toBeNull();
    expect((await trainee.db.rpc("workout_clips", { p_version_id: versionId })).error).not.toBeNull();
  });

  it("records a completed workout once, however often an offline phone retries", async () => {
    const id = randomUUID();
    const first = await record(trainee.db, id);
    expect(first.error).toBeNull();
    expect(first.data).toMatchObject({ completed: true, no_kettlebell: true, workout_name: workout.name, active_ms: 23 * 60_000 });
    const again = await record(trainee.db, id);
    expect(again.data.id).toBe(first.data.id);
    const n = await service.from("workout_completions").select("id", { count: "exact", head: true }).eq("user_id", trainee.id);
    expect(n.count).toBe(1);
  });

  it("refuses records that don't add up, gym classes, and people without access", async () => {
    expect((await record(trainee.db, randomUUID(), homeVersionId, { p_finished_at: iso(60 * 60_000) })).error?.message).toMatch(/add up/);
    expect((await record(trainee.db, randomUUID(), homeVersionId, { p_active_ms: 3 * 60 * 60_000 })).error?.message).toMatch(/add up/);
    expect((await record(trainee.db, randomUUID(), homeVersionId, { p_finished_at: new Date(now + 3600_000).toISOString() })).error).not.toBeNull();
    expect((await record(trainee.db, randomUUID(), versionId)).error).not.toBeNull();
    expect((await record(outsider.db, randomUUID())).error).not.toBeNull();
    expect((await record(screen.db, randomUUID())).error).not.toBeNull();
  });

  it("shows members only their own history, and staff everyone's", async () => {
    await record(member.db, randomUUID());
    const mine = await trainee.db.from("workout_completions").select("user_id").eq("organization_id", gymId);
    expect(new Set(mine.data!.map((r) => r.user_id))).toEqual(new Set([trainee.id]));

    const act = await coach.db.rpc("member_activity", { p_org: gymId, p_since: iso(24 * 3600_000) });
    expect(act.error).toBeNull();
    const who = new Set((act.data as { user_id: string }[]).map((r) => r.user_id));
    expect(who.has(trainee.id) && who.has(member.id)).toBe(true);
    expect((await trainee.db.rpc("member_activity", { p_org: gymId, p_since: iso(24 * 3600_000) })).error).not.toBeNull();
  });

  it("lets a member delete a history entry, but not someone else's", async () => {
    const theirs = await service.from("workout_completions").select("id").eq("user_id", member.id).limit(1).single();
    const tried = await trainee.db.from("workout_completions").delete().eq("id", theirs.data!.id).select("id");
    expect(tried.data).toEqual([]);
    const extra = await record(trainee.db, randomUUID());
    const gone = await trainee.db.from("workout_completions").delete().eq("id", extra.data.id).select("id");
    expect(gone.data).toEqual([{ id: extra.data.id }]);
  });

  it("lets a member delete their account; history goes, the signed waiver stays", async () => {
    expect((await coach.db.rpc("delete_my_account")).error?.message).toMatch(/admin/);
    expect((await screen.db.rpc("delete_my_account")).error).not.toBeNull();

    const del = await trainee.db.rpc("delete_my_account");
    expect(del.error).toBeNull();
    expect((await service.auth.admin.getUserById(trainee.id)).data.user).toBeNull();
    const left = await service.from("workout_completions").select("id", { count: "exact", head: true }).eq("user_id", trainee.id);
    expect(left.count).toBe(0);
    const kept = await service
      .from("waiver_acceptances")
      .select("user_id, typed_name")
      .eq("waiver_id", waiverId)
      .eq("email", `trainee-${run}@example.test`)
      .single();
    expect(kept.data).toEqual({ user_id: null, typed_name: "Tra Inee" });
  });
});

describe("members' own TVs: sign in with a code", () => {
  let viewer: { db: SupabaseClient; id: string };
  let unsigned: { db: SupabaseClient; id: string };
  let n = 0;
  const pollHash = () => `${run}${String(++n).padStart(4, "0")}`.padEnd(64, "a").replace(/[^0-9a-f]/g, "b");
  const start = async (hash: string) => {
    const r = await service.rpc("tv_login_start", { p_org: gymId, p_poll_hash: hash });
    if (r.error) throw r.error;
    return r.data as { code: string; expiresAt: string };
  };

  beforeAll(async () => {
    [viewer, unsigned] = await Promise.all([person("viewer"), person("unsigned")]);
    await service.rpc("apply_gymdesk_roster", {
      p_org: gymId,
      p_members: [
        { id: `gd-viewer-${run}`, email: `viewer-${run}@example.test`, name: "Vi Ewer", active: true },
        { id: `gd-unsigned-${run}`, email: `unsigned-${run}@example.test`, name: "Un Signed", active: true },
      ],
      p_full: false,
    });
    const s = await viewer.db.rpc("member_app_status", { p_org: gymId });
    await unsigned.db.rpc("member_app_status", { p_org: gymId });
    const a = await viewer.db.rpc("accept_waiver", { p_waiver_id: s.data.waiver.id, p_typed_name: "Vi Ewer", p_device: "test", p_age_confirmed: true });
    if (a.error) throw a.error;
  });
  afterAll(async () => {
    for (const p of [viewer, unsigned]) if (p) await service.auth.admin.deleteUser(p.id).catch(() => undefined);
  });

  it("only the server can make codes or collect a sign-in", async () => {
    for (const db of [viewer.db, screen.db, newClient()]) {
      expect((await db.rpc("tv_login_start", { p_org: gymId, p_poll_hash: pollHash() })).error).not.toBeNull();
      expect((await db.rpc("tv_login_claim", { p_poll_hash: pollHash() })).error).not.toBeNull();
      expect((await db.from("tv_logins").select("id")).data ?? []).toEqual([]);
    }
  });

  it("makes an 8-character code that's easy to read off a TV", async () => {
    const { code, expiresAt } = await start(pollHash());
    expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(9 * 60_000);
  });

  it("signs the TV in as the member who approved it, once", async () => {
    const hash = pollHash();
    const { code } = await start(hash);
    expect((await service.rpc("tv_login_claim", { p_poll_hash: hash })).data.status).toBe("waiting");

    const typed = `${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`;
    expect((await viewer.db.rpc("approve_tv_login", { p_code: typed })).data).toEqual({ ok: true });
    expect((await viewer.db.rpc("approve_tv_login", { p_code: code })).data.ok).toBe(false);

    const claim = await service.rpc("tv_login_claim", { p_poll_hash: hash });
    expect(claim.data).toEqual({ status: "approved", userId: viewer.id, email: `viewer-${run}@example.test` });
    expect((await service.rpc("tv_login_claim", { p_poll_hash: hash })).data.status).toBe("expired");
  });

  it("won't let a gym TV, an outsider or a member without a signed waiver approve", async () => {
    const { code } = await start(pollHash());
    expect((await screen.db.rpc("approve_tv_login", { p_code: code })).error?.code).toBe("42501");
    expect((await stranger.db.rpc("approve_tv_login", { p_code: code })).error?.code).toBe("42501");
    const outsider = await person("tvoutsider");
    try {
      for (const p of [unsigned, outsider]) {
        const r = await p.db.rpc("approve_tv_login", { p_code: code });
        expect(r.data.ok).toBe(false);
      }
    } finally {
      await service.auth.admin.deleteUser(outsider.id);
    }
    expect((await viewer.db.rpc("approve_tv_login", { p_code: "WRONG123" })).data.ok).toBe(false);
  });

  it("refuses an expired code, and a member paused after approving", async () => {
    const old = pollHash();
    const { code } = await start(old);
    await service.from("tv_logins").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("code", code);
    expect((await viewer.db.rpc("approve_tv_login", { p_code: code })).data.ok).toBe(false);
    expect((await service.rpc("tv_login_claim", { p_poll_hash: old })).data.status).toBe("expired");

    const hash = pollHash();
    const fresh = await start(hash);
    expect((await viewer.db.rpc("approve_tv_login", { p_code: fresh.code })).data.ok).toBe(true);
    await service.from("organization_members").update({ status: "paused" }).eq("organization_id", gymId).eq("user_id", viewer.id);
    expect((await service.rpc("tv_login_claim", { p_poll_hash: hash })).data.status).toBe("expired");
  });
});

describe("home library: categories and featured workouts", () => {
  let homeId = "";
  let draftId = "";
  let otherGym = "";
  let kettlebell = "";
  const extras = (db: SupabaseClient) => db.rpc("library_extras", { p_org: gymId });
  const today = async () => (await coach.db.rpc("gym_today", { p_org: gymId })).data as string;
  const monday = (day: string) => {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  };

  beforeAll(async () => {
    const withAlternatives = {
      ...workout,
      blocks: workout.blocks.map((b) => ({ ...b, exercises: b.exercises.map((e) => ({ ...e, bodyweightAlternative: "Squat Jumps" })) })),
    };
    const make = async (name: string) =>
      (await coach.db.from("workouts").insert({ organization_id: gymId, name, audience: "home", draft: withAlternatives, created_by: coach.id }).select("id").single()).data!.id as string;
    homeId = await make("Library home");
    draftId = await make("Library draft");
    const s = summarize(withAlternatives);
    const totals = { totalMs: s.totalMs, workMs: s.workMs, restMs: s.restMs, workIntervals: s.workIntervals, equipment: s.equipment };
    const p = await coach.db.rpc("publish_workout", { p_workout_id: homeId, p_data: withAlternatives, p_totals: totals });
    if (p.error) throw p.error;

    // The member signs whichever waiver is current, so the library is open to them.
    await service.from("organization_members").update({ status: "active" }).eq("organization_id", gymId).eq("user_id", member.id);
    const w = await service.from("waivers").select("id").eq("organization_id", gymId).order("version", { ascending: false }).limit(1).single();
    if (w.data) await member.db.rpc("accept_waiver", { p_waiver_id: w.data.id, p_typed_name: "Mem Ber", p_device: "test", p_age_confirmed: true });

    const g = await service.from("organizations").insert({ name: `Other gym ${run}`, slug: `other-${run}` }).select("id").single();
    otherGym = g.data!.id;
  });
  afterAll(async () => {
    if (otherGym) await service.from("organizations").delete().eq("id", otherGym);
  });

  it("lets staff make categories, unique regardless of case, and keeps them from members", async () => {
    const c = await coach.db.from("workout_categories").insert({ organization_id: gymId, name: "Kettlebell" }).select("id").single();
    expect(c.error).toBeNull();
    kettlebell = c.data!.id;
    expect((await admin.db.from("workout_categories").insert({ organization_id: gymId, name: " kettlebell " })).error?.code).toBe("23505");
    expect((await member.db.from("workout_categories").insert({ organization_id: gymId, name: "Mine" })).error).not.toBeNull();
    expect((await member.db.from("workout_categories").select("id").eq("organization_id", gymId)).data).toEqual([]);
    expect((await coach.db.from("workout_categories").delete().eq("id", kettlebell)).count ?? 0).toBe(0);
  });

  it("only puts a workout in a category from its own gym", async () => {
    const theirs = await service.from("workout_categories").insert({ organization_id: otherGym, name: "Theirs" }).select("id").single();
    expect((await coach.db.from("workouts").update({ category_id: theirs.data!.id }).eq("id", homeId)).error).not.toBeNull();
    expect((await coach.db.from("workouts").update({ category_id: kettlebell }).eq("id", homeId)).error).toBeNull();
  });

  it("features only published home workouts, with weeks starting on Monday", async () => {
    const day = await today();
    const feature = (db: SupabaseClient, kind: string, starts_on: string, workout_id: string) =>
      db.from("featured_workouts").insert({ organization_id: gymId, kind, starts_on, workout_id });

    expect((await feature(coach.db, "day", day, workoutId)).error?.message).toMatch(/published home workout/); // a class
    expect((await feature(coach.db, "day", day, draftId)).error?.message).toMatch(/published home workout/);
    expect((await feature(member.db, "day", day, homeId)).error).not.toBeNull();
    const notMonday = monday(day) === day ? new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10) : day;
    expect((await feature(coach.db, "week", notMonday, homeId)).error).not.toBeNull();

    expect((await feature(coach.db, "day", day, homeId)).error).toBeNull();
    expect((await feature(coach.db, "week", monday(day), homeId)).error).toBeNull();
    expect((await feature(admin.db, "day", day, homeId)).error?.code).toBe("23505"); // one pick per day
  });

  it("shows members today's picks and the categories once the waiver is signed", async () => {
    const r = await extras(member.db);
    expect(r.error).toBeNull();
    expect(r.data).toMatchObject({
      today: await today(),
      categories: [{ id: kettlebell, name: "Kettlebell" }],
      workoutCategory: { [homeId]: kettlebell },
      day: homeId,
      week: homeId,
    });
    expect((await extras(coach.db)).error).toBeNull();
    expect((await extras(stranger.db)).error).not.toBeNull();
    expect((await extras(screen.db)).error).not.toBeNull();
    expect((await member.db.from("featured_workouts").select("id").eq("organization_id", gymId)).data).toEqual([]);
  });

  it("drops a removed category from its workouts, and an archived workout from the picks", async () => {
    expect((await coach.db.from("workout_categories").update({ archived_at: new Date().toISOString() }).eq("id", kettlebell)).error).toBeNull();
    expect((await service.from("workouts").select("category_id").eq("id", homeId).single()).data!.category_id).toBeNull();
    expect((await coach.db.from("workouts").update({ category_id: kettlebell }).eq("id", homeId)).error?.message).toMatch(/removed/);
    // The name is free again.
    expect((await coach.db.from("workout_categories").insert({ organization_id: gymId, name: "Kettlebell" })).error).toBeNull();

    expect((await admin.db.from("workouts").update({ archived_at: new Date().toISOString() }).eq("id", homeId)).error).toBeNull();
    const r = await extras(member.db);
    expect(r.data).toMatchObject({ day: null, week: null, workoutCategory: {} });
    expect((await admin.db.from("workouts").update({ archived_at: null }).eq("id", homeId)).error).toBeNull();
  });

  it("counts 'today' in the gym's own time zone", async () => {
    const before = (await service.from("organizations").select("settings").eq("id", gymId).single()).data!.settings;
    const dateIn = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
    try {
      for (const tz of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
        await service.from("organizations").update({ settings: { ...before, timezone: tz } }).eq("id", gymId);
        expect(await today()).toBe(dateIn(tz));
      }
      await service.from("organizations").update({ settings: { ...before, timezone: "Not/AZone" } }).eq("id", gymId);
      expect(await today()).toBe(dateIn("America/Denver"));
    } finally {
      await service.from("organizations").update({ settings: before }).eq("id", gymId);
    }
  });
});

describe("abbreviations", () => {
  it("lets staff keep the gym's list, one meaning per term regardless of case, and keeps it from members", async () => {
    const a = await coach.db
      .from("workout_abbreviations")
      .insert({ organization_id: gymId, term: "SDHP", meaning: "Sumo deadlift high pull" })
      .select("id")
      .single();
    expect(a.error).toBeNull();
    const id = a.data!.id as string;
    expect((await admin.db.from("workout_abbreviations").insert({ organization_id: gymId, term: "sdhp", meaning: "Other" })).error?.code).toBe("23505");
    // Terms are written without spaces around them or an "=" (that's the key-line separator).
    expect((await coach.db.from("workout_abbreviations").insert({ organization_id: gymId, term: " KB ", meaning: "Kettlebell" })).error?.code).toBe("23514");
    expect((await coach.db.from("workout_abbreviations").insert({ organization_id: gymId, term: "A=B", meaning: "x" })).error?.code).toBe("23514");

    expect((await member.db.from("workout_abbreviations").insert({ organization_id: gymId, term: "MINE", meaning: "x" })).error).not.toBeNull();
    expect((await member.db.from("workout_abbreviations").select("id").eq("organization_id", gymId)).data).toEqual([]);
    await member.db.from("workout_abbreviations").delete().eq("id", id);

    const u = await admin.db.from("workout_abbreviations").update({ meaning: "Sumo deadlift high-pull" }).eq("id", id).select("meaning, created_at, updated_at").single();
    expect(u.data?.meaning).toBe("Sumo deadlift high-pull");
    expect(u.data!.updated_at >= u.data!.created_at).toBe(true);

    const d = await coach.db.from("workout_abbreviations").delete().eq("id", id).select("id");
    expect(d.data).toHaveLength(1);
  });
});

describe("training programs", () => {
  it("lets staff save a program with its schedule in one go, and keeps programs from members", async () => {
    const w = await coach.db
      .from("workouts")
      .insert({ organization_id: gymId, name: `Program workout ${run}`, draft: workout, created_by: coach.id })
      .select("id")
      .single();
    expect(w.error).toBeNull();
    const workoutId = w.data!.id as string;

    const save = (db: SupabaseClient, id: string | null, days: unknown[], weeks = 4) =>
      db.rpc("save_training_program", {
        p_org: gymId,
        p_id: id,
        p_name: "  Fight camp  ",
        p_description: "Four weeks before the smoker",
        p_starts_on: "2027-01-04",
        p_weeks: weeks,
        p_days: days,
      });

    const created = await save(coach.db, null, [
      { day: 0, workout_id: workoutId, note: "" },
      { day: 2, workout_id: null, note: "Run 3 miles" },
      { day: 3, workout_id: null, note: "  " }, // empty days are left out
    ]);
    expect(created.error).toBeNull();
    const id = created.data as string;

    const read = async () =>
      (
        await admin.db
          .from("training_programs")
          .select("name, starts_on, ends_on, training_program_days(day, workout_id, note)")
          .eq("id", id)
          .single()
      ).data!;
    let p = await read();
    expect(p.name).toBe("Fight camp");
    expect(p.ends_on).toBe("2027-01-31");
    expect(p.training_program_days).toHaveLength(2);

    // Saving again replaces the schedule.
    expect((await save(admin.db, id, [{ day: 27, workout_id: workoutId, note: "Test day" }])).error).toBeNull();
    p = await read();
    expect(p.training_program_days).toEqual([{ day: 27, workout_id: workoutId, note: "Test day" }]);

    // Days must fall inside the program.
    expect((await save(coach.db, id, [{ day: 28, workout_id: workoutId, note: "" }])).error?.code).toBe("23514");

    // Members can't plan or see programs.
    expect((await save(member.db, null, [])).error?.code).toBe("42501");
    expect((await member.db.from("training_programs").select("id").eq("organization_id", gymId)).data).toEqual([]);
    expect((await member.db.from("training_program_days").select("day").eq("program_id", id)).data).toEqual([]);

    // Removing a workout leaves the day's note in place; deleting the program takes its days.
    await service.from("workouts").delete().eq("id", workoutId);
    p = await read();
    expect(p.training_program_days).toEqual([{ day: 27, workout_id: null, note: "Test day" }]);
    expect((await coach.db.from("training_programs").delete().eq("id", id).select("id")).data).toHaveLength(1);
    expect((await service.from("training_program_days").select("day").eq("program_id", id)).data).toEqual([]);
  });
});

describe("members following programs", () => {
  let follower: { db: SupabaseClient; id: string };
  beforeAll(async () => {
    follower = await person("follower");
    await service.rpc("apply_gymdesk_roster", {
      p_org: gymId,
      p_members: [{ id: `gd-follower-${run}`, email: `follower-${run}@example.test`, name: "Fol Lower", active: true }],
      p_full: false,
    });
    const s = await follower.db.rpc("member_app_status", { p_org: gymId });
    const a = await follower.db.rpc("accept_waiver", { p_waiver_id: s.data.waiver.id, p_typed_name: "Fol Lower", p_device: "test", p_age_confirmed: true });
    if (a.error) throw a.error;
  });
  afterAll(async () => {
    if (follower) await service.auth.admin.deleteUser(follower.id).catch(() => undefined);
  });

  it("opens a class workout to the members a program is assigned to, and only them", async () => {
    // A published class workout: not in the home library.
    const w = await coach.db
      .from("workouts")
      .insert({ organization_id: gymId, name: `Class for program ${run}`, draft: workout, created_by: coach.id })
      .select("id")
      .single();
    const classId = w.data!.id as string;
    const s = summarize(workout);
    const totals = { totalMs: s.totalMs, workMs: s.workMs, restMs: s.restMs, workIntervals: s.workIntervals, equipment: s.equipment };
    const v = await coach.db.rpc("publish_workout", { p_workout_id: classId, p_data: workout, p_totals: totals });
    const classVersion = v.data.id as string;

    const today = (await follower.db.rpc("gym_today", { p_org: gymId })).data as string;
    const save = (members: string[] | null) =>
      coach.db.rpc("save_training_program", {
        p_org: gymId,
        p_id: null,
        p_name: "Assigned camp",
        p_description: "",
        p_starts_on: today,
        p_weeks: 4,
        p_days: [{ day: 0, workout_id: classId, note: "Go hard" }],
        p_members: members,
      });
    const versionVisible = async () =>
      ((await follower.db.from("workout_versions").select("id").eq("id", classVersion)).data ?? []).length > 0;
    const finish = (clientId: string) =>
      follower.db.rpc("record_completion", {
        p_client_id: clientId,
        p_version_id: classVersion,
        p_started_at: new Date(Date.now() - 30 * 60_000).toISOString(),
        p_finished_at: new Date(Date.now() - 5 * 60_000).toISOString(),
        p_active_ms: 23 * 60_000,
        p_completed: true,
        p_no_kettlebell: false,
      });

    // Not assigned: nothing to see or log. Coaches can't be put on a program.
    const unassigned = await save([coach.id]);
    expect(unassigned.error).toBeNull();
    expect((await service.from("training_program_members").select("user_id").eq("program_id", unassigned.data)).data).toEqual([]);
    expect(await versionVisible()).toBe(false);
    expect((await follower.db.rpc("workout_clips", { p_version_id: classVersion })).error?.code).toBe("42501");
    expect((await finish(randomUUID())).error?.code).toBe("42501");
    expect(((await follower.db.rpc("my_programs", { p_org: gymId })).data as { programs: unknown[] }).programs).toEqual([]);

    // Admins follow every program without being on it; coaches don't.
    const adminSees = (await admin.db.rpc("my_programs", { p_org: gymId })).data as { programs: { id: string }[]; versions: { id: string }[] };
    expect(adminSees.programs.map((p) => p.id)).toContain(unassigned.data);
    expect(adminSees.versions.map((x) => x.id)).toContain(classVersion);
    const byAdmin = await admin.db.rpc("record_completion", {
      p_client_id: randomUUID(),
      p_version_id: classVersion,
      p_started_at: new Date(Date.now() - 30 * 60_000).toISOString(),
      p_finished_at: new Date(Date.now() - 5 * 60_000).toISOString(),
      p_active_ms: 23 * 60_000,
      p_completed: true,
      p_no_kettlebell: false,
    });
    expect(byAdmin.error).toBeNull();
    await service.from("workout_completions").delete().eq("id", byAdmin.data.id);
    const coachSees = (await coach.db.rpc("my_programs", { p_org: gymId })).data as { programs: { id: string }[] };
    expect(coachSees.programs.map((p) => p.id)).not.toContain(unassigned.data);
    expect((await service.from("training_program_members").select("user_id").eq("program_id", unassigned.data)).data).toEqual([]);

    // Assigned: the program shows with its workout ready to play, and finishing it is logged.
    const assigned = await save([follower.id]);
    expect(assigned.error).toBeNull();
    expect(await versionVisible()).toBe(true);
    expect((await follower.db.rpc("workout_clips", { p_version_id: classVersion })).error).toBeNull();
    expect((await finish(randomUUID())).error).toBeNull();
    const mine = (await follower.db.rpc("my_programs", { p_org: gymId })).data as {
      today: string;
      programs: { name: string; days: { day: number; note: string; version_id: string }[] }[];
      versions: { id: string }[];
      completions: { workout_id: string; on: string }[];
    };
    expect(mine.today).toBe(today);
    expect(mine.programs).toHaveLength(1);
    expect(mine.programs[0]).toMatchObject({ name: "Assigned camp", days: [{ day: 0, note: "Go hard", version_id: classVersion }] });
    expect(mine.versions.map((x) => x.id)).toEqual([classVersion]);
    expect(mine.completions).toEqual([{ workout_id: classId, on: today }]);

    // Members only see their own assignments, and can't change them.
    expect((await follower.db.from("training_program_members").select("program_id")).data).toEqual([{ program_id: assigned.data }]);
    expect((await follower.db.from("training_program_members").delete().eq("program_id", assigned.data).select()).data).toEqual([]);
    expect(
      (await follower.db.from("training_program_members").insert({ program_id: unassigned.data, organization_id: gymId, user_id: follower.id })).error,
    ).not.toBeNull();

    // Saving without p_members leaves who follows it alone; an empty list takes everyone off.
    expect(
      (
        await coach.db.rpc("save_training_program", {
          p_org: gymId, p_id: assigned.data, p_name: "Assigned camp", p_description: "", p_starts_on: today, p_weeks: 4, p_days: [],
        })
      ).error,
    ).toBeNull();
    expect((await coach.db.from("training_program_members").select("user_id").eq("program_id", assigned.data)).data).toHaveLength(1);
    await coach.db.from("training_program_members").delete().eq("program_id", assigned.data);
    expect(await versionVisible()).toBe(false);

    await coach.db.from("training_programs").delete().in("id", [assigned.data, unassigned.data]);
  });

  it("flags workouts whose saved draft hasn't been published", async () => {
    const flag = async (id: string) =>
      ((await coach.db.from("workouts").select("unpublished_changes").eq("id", id).single()).data as { unpublished_changes: boolean })
        .unpublished_changes;
    const w = await coach.db
      .from("workouts")
      .insert({ organization_id: gymId, name: `Draft check ${run}`, draft: workout, created_by: coach.id })
      .select("id")
      .single();
    const id = w.data!.id as string;
    // Never published: nothing for members to be behind on.
    expect(await flag(id)).toBe(false);

    const s = summarize(workout);
    const totals = { totalMs: s.totalMs, workMs: s.workMs, restMs: s.restMs, workIntervals: s.workIntervals, equipment: s.equipment };
    expect((await coach.db.rpc("publish_workout", { p_workout_id: id, p_data: { ...workout, id }, p_totals: totals })).error).toBeNull();
    expect(await flag(id)).toBe(false);

    // Saving a draft that matches (the builder adds the id) still isn't a change.
    await coach.db.from("workouts").update({ draft: { ...workout, id } }).eq("id", id);
    expect(await flag(id)).toBe(false);

    // Renaming in a saved draft is.
    await coach.db.from("workouts").update({ name: "Renamed", draft: { ...workout, id, name: "Renamed" } }).eq("id", id);
    expect(await flag(id)).toBe(true);

    // Publishing again clears it.
    expect(
      (await coach.db.rpc("publish_workout", { p_workout_id: id, p_data: { ...workout, id, name: "Renamed" }, p_totals: totals })).error,
    ).toBeNull();
    expect(await flag(id)).toBe(false);

    await service.from("workouts").update({ archived_at: new Date().toISOString() }).eq("id", id);
  });

  it("puts members on a program before they sign in, by email, and hands it over when they do", async () => {
    const lateEmail = `latecomer-${run}@example.test`;
    expect((await coach.db.rpc("add_manual_member", { p_org: gymId, p_email: lateEmail, p_name: "Late Comer" })).error).toBeNull();
    const today = (await coach.db.rpc("gym_today", { p_org: gymId })).data as string;
    const save = (id: string | null, invites: string[] | null) =>
      coach.db.rpc("save_training_program", {
        p_org: gymId, p_id: id, p_name: "Early bird camp", p_description: "", p_starts_on: today, p_weeks: 4, p_days: [],
        p_members: null, p_invites: invites,
      });
    const invites = async (id: string) =>
      ((await service.from("training_program_invites").select("email").eq("program_id", id)).data ?? []).map((r) => r.email).sort();
    const followers = async (id: string) =>
      ((await service.from("training_program_members").select("user_id").eq("program_id", id)).data ?? []).map((r) => r.user_id).sort();

    // Only roster emails are kept, matched without regard to case.
    const prog = await save(null, [`  ${lateEmail.toUpperCase()} `, `nobody-${run}@example.test`]);
    expect(prog.error).toBeNull();
    const id = prog.data as string;
    let late: { db: SupabaseClient; id: string } | undefined;
    try {
      expect(await invites(id)).toEqual([lateEmail]);
      // Members can't see or add invites.
      expect((await follower.db.from("training_program_invites").select("email")).data).toEqual([]);
      expect((await follower.db.from("training_program_invites").insert({ program_id: id, organization_id: gymId, email: lateEmail })).error).not.toBeNull();

      // Someone who has already signed in goes straight onto the program.
      expect((await save(id, [lateEmail, `follower-${run}@example.test`])).error).toBeNull();
      expect(await invites(id)).toEqual([lateEmail]);
      expect(await followers(id)).toEqual([follower.id]);

      // Saving without p_invites leaves them alone.
      expect((await save(id, null)).error).toBeNull();
      expect(await invites(id)).toEqual([lateEmail]);

      // First sign-in: the program is theirs.
      late = await person("latecomer");
      expect((await late.db.rpc("member_app_status", { p_org: gymId })).data.access).toBe("member");
      expect(await invites(id)).toEqual([]);
      expect(await followers(id)).toEqual([follower.id, late.id].sort());
      expect((await late.db.from("training_program_members").select("program_id")).data).toEqual([{ program_id: id }]);

      // An empty list clears waiting invites.
      expect((await coach.db.rpc("add_manual_member", { p_org: gymId, p_email: `waiting-${run}@example.test` })).error).toBeNull();
      expect((await save(id, [`waiting-${run}@example.test`])).error).toBeNull();
      expect(await invites(id)).toEqual([`waiting-${run}@example.test`]);
      expect((await save(id, [])).error).toBeNull();
      expect(await invites(id)).toEqual([]);
    } finally {
      await coach.db.from("training_programs").delete().eq("id", id);
      if (late) await service.auth.admin.deleteUser(late.id).catch(() => undefined);
      await service.from("gymdesk_roster").delete().eq("organization_id", gymId).eq("source", "manual");
    }
  });
});
