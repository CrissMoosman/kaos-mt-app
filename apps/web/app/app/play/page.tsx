"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { compile, liveTimeline, position, type SessionState } from "@kaos/engine";
import { SoloPlayer } from "@/components/member/SoloPlayer";
import { PREP_SEC } from "@/components/tv/TvPlayer";
import { openClips } from "@/lib/clips";
import { flushOutbox, queueCompletion } from "@/lib/history";
import { MIN_RECORD_MS, activeMs, clearPlay, readPlay, savePlay, type SoloPlay } from "@/lib/solo";
import { hasSupabase, supabase } from "@/lib/supabase";

/**
 * A member's workout on their own phone. Everything it needs (the workout,
 * its clips, the session) is already on the phone, so it runs to the end with
 * no signal; the history entry is sent once the phone is back online.
 */
export default function SoloPlayPage() {
  const [play, setPlay] = useState<SoloPlay | null>(null);
  const [clips, setClips] = useState<Record<string, { url: string; path: string }>>({});
  const [saveText, setSaveText] = useState<string | null>(null);
  const [speed, setSpeed] = useState(1);
  const clock = useRef<() => number>(() => Date.now());
  const playRef = useRef<SoloPlay | null>(null);
  const db = useMemo(() => (hasSupabase() ? supabase() : null), []);

  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js", { scope: "/app" }).catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    const p = readPlay();
    if (!p) {
      window.location.replace("/app");
      return;
    }
    // ?speed=10 runs it faster, for checking a workout end to end.
    const s = Math.min(60, Math.max(1, Number(new URLSearchParams(window.location.search).get("speed")) || 1));
    if (s > 1) {
      const origin = Date.now();
      clock.current = () => origin + (Date.now() - origin) * s;
      // A sped-up clock can't resume a real-time session: start it fresh.
      if (p.state.status !== "lobby") return void window.location.replace("/app");
    }
    setSpeed(s);
    playRef.current = p;
    setPlay(p);
    let release = () => {};
    void openClips(p.clipPaths).then(({ urls, release: r }) => {
      release = r;
      const byName: Record<string, { url: string; path: string }> = {};
      for (const [name, url] of Object.entries(urls)) byName[name] = { url, path: p.clipPaths[name]! };
      setClips(byName);
    });
    return () => release();
  }, []);

  const send = useCallback(async () => {
    if (!db) return;
    const r = await flushOutbox(db);
    setSaveText(
      r.left > 0
        ? "Saved on this phone. It’ll go into your history when you’re back online."
        : r.dropped > 0
          ? "This workout couldn’t be saved to your history."
          : "Saved to your history.",
    );
  }, [db]);

  // Back online with something waiting: send it.
  useEffect(() => {
    const onOnline = () => void send();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [send]);

  const finish = useCallback(
    (p: SoloPlay, state: SessionState, completed: boolean) => {
      if (p.recorded) return p;
      const t = clock.current();
      const active = activeMs(state, t, speed);
      const next = { ...p, state, recorded: true };
      if (active >= MIN_RECORD_MS / (speed > 1 ? speed : 1) && p.startedWall) {
        queueCompletion({
          clientId: p.clientId,
          versionId: p.versionId,
          workoutName: p.workout.name,
          startedAt: p.startedWall,
          finishedAt: new Date().toISOString(),
          activeMs: Math.min(active, Date.now() - Date.parse(p.startedWall)),
          completed,
          noKettlebell: p.noKettlebell,
        });
        setSaveText("Saving…");
        void send();
      } else {
        setSaveText("Too short to go in your history.");
      }
      return next;
    },
    [send, speed],
  );

  const commit = useCallback(
    (command: { type: string }, state: SessionState) => {
      const p = playRef.current;
      if (!p) return;
      let next: SoloPlay = { ...p, state };
      if (command.type === "start") next.startedWall = new Date().toISOString();
      if (state.status === "ended") next = finish(next, state, false);
      playRef.current = next;
      setPlay(next);
      if (speed === 1) savePlay(next);
    },
    [finish, speed],
  );

  // Reaching the end isn't a command: watch for it.
  const base = useMemo(() => (play ? compile(play.workout, { prepSec: PREP_SEC }) : null), [play?.workout]);
  useEffect(() => {
    if (!play || !base || play.recorded || play.state.status !== "running") return;
    const timer = window.setInterval(() => {
      const p = playRef.current;
      if (!p || p.recorded || p.state.status !== "running") return;
      const tl = liveTimeline(base, p.state);
      if (position(tl, p.state, clock.current()).done) {
        const next = finish(p, p.state, true);
        playRef.current = next;
        setPlay(next);
        if (speed === 1) savePlay(next);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [play, base, finish, speed]);

  const exit = () => {
    const p = playRef.current;
    // Leaving mid-workout keeps it for later; a finished one is cleared.
    if (p && (p.recorded || p.state.status === "lobby")) clearPlay();
    window.location.href = "/app";
  };

  const now = useCallback(() => clock.current(), []);
  if (!play) return <main className="solo" />;
  return (
    <SoloPlayer
      workout={play.workout}
      session={play.state}
      clock={now}
      speed={speed}
      clips={clips}
      commit={commit}
      saveText={saveText}
      onExit={exit}
    />
  );
}
