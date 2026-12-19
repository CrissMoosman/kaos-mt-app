# KAOSMT Training

Workout builder and gym TV timer for KAOSMT. Spec: "KAOSMT Workout System: Technical Spec v2".

## What's here

- `packages/engine`: the timer engine in plain TypeScript, with no React. It turns blocks into a flat
  timeline, does the session maths (pause, skip, +30 s) and the audio cue schedule, and reads workouts
  pasted as text or JSON. Tests use the 23-minute reference workout.
- `supabase/`: the database. One migration holds the tables, row-level security on every table, and the
  functions the app calls:
  - `publish_workout` saves a new version, which can't be changed afterwards.
  - `load_session` puts a workout on a room's TV.
  - `session_command` applies a command with a stale-command check and logs who sent it.
  - `display_status`, `pair_display` and `revoke_display` handle TV pairing.
  - `server_now` gives every screen the same clock.
- `apps/web`: the Next.js app.
  - `/coach`: sign in by email link, publish workouts, pair TVs, put a workout on a room and run it
    (start, pause, skip, +30 s, end).
  - `/tv`: the gym TV. It shows a 6-digit pairing code, then the room's workout, following the coach's
    commands live. The LG remote works too: OK pause, ◀ ▶ skip, ▲ +30 s, ▼ restart block, M mute,
    Back twice to end.
  - `/paste`: new workout from text or JSON; `?workout=<id>` edits a saved one.
  - `/tv/local`: the TV with no network, using this browser's storage. `?speed=10` runs at 10× speed.

### Weeks 3–4: the builder

- `/builder`: build a workout from block shapes (4 × 60 s, A/B alternating, 5 × 3 min rounds, custom,
  rest) or from the gym's saved blocks. Exercises come from the gym's library, kettlebell moves first;
  typing a new name adds it. Drag the ⠿ handle to reorder blocks and exercises (mouse, finger after a
  short press, or keyboard: Space, arrows, Space). Live totals and warnings, TV preview at 10×/30×,
  save draft, publish, and a version list where any older version can be reopened. On a phone it is one
  list with bottom sheets and a save bar. `?workout=<id>` edits, `?duplicate=<id>` copies.
- The home rule: a home workout can't be published while a kettlebell move has no bodyweight version.
  The builder blocks it and so does `publish_workout`. A bodyweight version typed once is remembered in
  the library (`exercise_alternatives`). The seeded bodyweight versions are placeholders for coaches to
  review.
- Tables added: `exercises`, `exercise_alternatives`, `block_templates` (saved blocks; archived, never
  deleted). `workout_history` lists versions with who published them.

### Week 5: phone remote and rooms

- `/remote`: the coach's phone during class. Today screen: pick the room, then a pinned or recent class
  workout, then Start. Live: the TV mirrored (exercise, countdown, up next, time left), a big
  Pause/Resume, Next and +30 s; More has Back, Restart block, Add rest, Mute and a hold-to-end button.
  It shows whether it's connected and whether the room's TVs are on with sound armed, and keeps the
  phone's screen awake. Sign-in once per phone (`/login?next=/remote`).
- Rooms: admins add and rename rooms on the coach page. Each room has exactly one sound TV (the first
  one paired, or the one a coach picks); the others stay silent so bells don't echo.
- TVs report in every 15 s (`display_heartbeat`) with whether their sound is armed, and show
  "Connection lost · still running" when they can't reach the server.
- Pinned workouts (☆ on the coach page) come first on the remote.
- The engine has "add rest": during work it adds a rest after the current exercise; during rest it
  makes that rest longer.

How commands work: the phone or TV runs the engine to work out the new state, then `session_command`
stores it only if nobody else changed the session first. Two people pressing Next at once skip one
segment, not two.

## Running it locally

Needs Docker Desktop running, and the Supabase command-line tool (`brew install supabase/tap/supabase`).

```bash
npm install
supabase start                      # local database, sign-in, realtime and a test mailbox
cp apps/web/.env.example apps/web/.env.local
# put the API URL and anon key from `supabase status` into .env.local
npm run dev                         # http://localhost:3000
```

Sign-in emails don't leave your computer: open them at http://localhost:54324. The first person to sign
in sets up the gym and becomes its admin.

To try the TV and coach side by side on one computer, open the coach page at `http://localhost:3000/coach`
and the TV at `http://127.0.0.1:3000/tv`. Different addresses keep the two sign-ins apart.

## Tests

```bash
npm test          # engine
npm run test:db   # database rules and commands; needs `supabase start`
npm run typecheck
npm run build     # stop `npm run dev` first: both use apps/web/.next
```

`supabase db reset` rebuilds the local database from the migration and `supabase/seed.sql`.

## Testing on the LG TV

With `supabase start` and `npm run dev` running, open `http://<this-computer's-ip>:3000/tv` in the LG's
web browser on the same Wi-Fi. Pair it from the coach page. Check:

- The pairing code shows, and the TV switches to the room within a few seconds of pairing.
- OK turns on the sound, and the bells can be heard across the room.
- A workout started from the coach page starts on the TV, and a pause from the remote shows on the coach
  page.
- The countdown stays smooth, and the screen doesn't dim or sleep. Turn off the LG screen saver and auto
  power-off.
