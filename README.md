# KAOSMT Training

Workout builder and gym TV timer for KAOSMT. Spec: "KAOSMT Workout System: Technical Spec v2".

## Week 1 (this build)

- `packages/engine`: the timer engine in plain TypeScript, with no React. It turns blocks into a flat
  timeline, does the session maths (pause, skip, +30 s, stale-command checks) and the audio cue schedule,
  and reads pasted workout text. Tests use the 23-minute reference workout.
- `apps/web`: Next.js app.
  - `/tv` is the gym TV screen: lobby, get-ready countdown, work, rest and finish views, with bells and
    beeps. Controls: OK/Space pause, ◀ ▶ skip, ▲ +30 s, ▼ restart block, M mute, Back twice to end.
    `/tv?speed=10` runs at 10× speed for checking transitions.
  - `/paste` turns workout text into blocks and sends it to the TV.

Workouts and the running session are kept in the browser's local storage for now. Supabase comes in later
weeks.

## Commands

```bash
npm install
npm test          # engine tests
npm run typecheck
npm run dev       # http://localhost:3000
npm run build
```

## Testing on the LG TV

Run `npm run dev`, then open `http://<this-computer's-ip>:3000/tv` in the LG's web browser on the same
Wi-Fi. Check:

- Pressing OK on the remote starts the workout with sound.
- Arrow keys and Back work.
- The screen doesn't dim or sleep. Turn off the LG screen saver and auto power-off.
- The countdown stays smooth.
- The sound can be heard across the room.
