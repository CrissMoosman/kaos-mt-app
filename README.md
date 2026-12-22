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
  - `/coach`: sign in with email and password, publish workouts, pair TVs, put a workout on a room and run it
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

### Week 6: class keeps running when the internet drops

- Direct link: while online, the phone opens a WebRTC data channel to each TV in the room over the
  gym Wi-Fi, set up on the private Realtime channel `direct:<room id>` (only the room's coaches and its
  TVs can use it). Local addresses only: no STUN/TURN servers. Commands go over both paths; with no
  internet the TV takes them over Wi-Fi and sends its state back, so the phone keeps mirroring it.
- Catch-up: the TV tracks the newest seq the database has confirmed. When it holds newer state (offline
  commands from the phone or its own remote) it writes it back with `session_sync`; the higher seq wins,
  a tie keeps the database's.
- Reloads: the TV saves a snapshot (session, workout, clock offset) in the browser and resumes from it at
  once, even offline. In production a service worker (`public/sw.js`) caches the TV pages and their code,
  so `/tv` opens with no internet at all. After a reload, press OK to turn the sound back on.
- Limits: the link must open while the internet is up; it needs a Wi-Fi network that lets devices reach
  each other (guest networks often don't). A phone that arrives after the internet is down can't take
  control until it's back; the TV's own remote still works.
- `npm run build` then the `web-prod` entry in `.claude/launch.json` serves the production build on port
  3000, to test the service worker. Delete `apps/web/.next` before going back to `npm run dev`.

How commands work: the phone or TV runs the engine to work out the new state, then `session_command`
stores it only if nobody else changed the session first. Two people pressing Next at once skip one
segment, not two.

### Week 7: members, the waiver and the home library

- Who gets in: GymDesk owns sign-up and billing. The app keeps a copy of GymDesk's member list
  (`gymdesk_roster`). A member signs in at `/app` with the same email; on first visit
  `member_app_status` matches the email to an active roster entry and makes them a member.
  Inactive in GymDesk → access removed at the next sync; active again → restored.
  A coach's manual pause (coach page → Members) stays until a coach lifts it, whatever GymDesk says.
- Getting the list in, two ways, both through `apply_gymdesk_roster`:
  - Coach page → Members → Sync from GymDesk: upload GymDesk's member export (CSV). Columns are
    matched loosely (email required; status, name, plan, id optional). "Full list" means anyone
    missing loses access.
  - `POST /api/gymdesk/sync` with `Authorization: Bearer $GYMDESK_SYNC_SECRET`: a whole list
    (`{"members": [...]}`) or one change (`{"member": {...}}`), for Zapier or a GymDesk webhook if
    available. Needs `SUPABASE_SERVICE_ROLE_KEY` and `GYMDESK_SYNC_SECRET` set on the server.
    An empty full list is refused, so a bad export can't lock everyone out.
  - Optional: set `organizations.settings.gymdesk_remote_plans` to a list of plan names, and only
    those plans get app access. Without it, any active plan does.
- Waiver: admins write and publish it on the coach page; published versions can't be edited.
  Members must scroll to the end, tick the box and type their name; nothing opens until they do
  (the database enforces it, not just the screen). A new version blocks everyone until they accept
  it again. Acceptances are never edited or deleted, and survive account deletion with the user id
  cleared. Admins can export them as CSV. **The text must come from KAOSMT's lawyer.**
- Library: `home_library` returns the newest version of each home workout. Filters for length and
  "No equipment". Before starting: total time, blocks, equipment and a "No kettlebell" switch
  (`withoutKettlebell` in the engine) that swaps each kettlebell move for its bodyweight version,
  keeping the timing. Start runs it in the offline TV player for now; the phone player is week 8.
- Profile: the member can reread the waiver they signed.

### Week 8: training at home

- Player (`/app/play`): the TV layout made for one phone, with the move's demo clip looping,
  the same bells and beeps, big Back / Pause / Skip buttons, +30 s and End (tap twice). The screen
  stays awake. A reload picks up at the same second. `?speed=10` runs a workout fast, for checking.
- Clips: coach page → Exercise clips. A short loop (MP4, WebM or GIF, under 15 MB) per library move
  and per bodyweight version, in the private `exercise-clips` Storage bucket. Only staff can upload;
  only staff and members with a signed waiver can watch. `workout_clips` lists the clips a workout
  needs by exercise name, so pasted workouts and swapped moves find theirs too. Before a member
  starts, every clip is downloaded into the browser's Cache Storage, so it plays with no signal.
- History: a finished workout goes into an outbox on the phone first, then `record_completion`
  saves it once online (each carries its own id, so retries never double it). Workouts under a
  minute aren't recorded. The History tab shows minutes and workouts this week (from Monday) and
  a streak of days in a row. Members can remove entries.
- Coach view: coach page → Members shows each member's last 30 days, and Recent training lists
  the last 7 days (`member_activity`).
- Leaving: Profile → Delete my account (`delete_my_account`) removes the account, profile and
  history; signed waivers stay, without the user id. Staff accounts can't delete themselves this way.
- Offline: in production the service worker also caches `/app` and `/app/play` (scope `/app`), so a
  member's workout reopens with no signal.

### Finishing the MVP: TVs at home, Google and Apple sign-in, focus

- A member's own TV (`/tv/home`): the TV's browser shows an 8-character code; the member types
  it in the app under Profile → Show on a TV (`approve_tv_login`). The TV asks
  `POST /api/tv-login` every 3 s with a secret only it holds (the database keeps just its hash);
  once approved, the server hands it a one-time sign-in for that member (needs
  `SUPABASE_SERVICE_ROLE_KEY`). Codes last 10 minutes and work once; access is checked again at
  sign-in, so a paused member's code fails. Then the remote picks: ▲ ▼ and OK, No kettlebell, a
  focus filter, Back from a workout's start screen, and Sign out of this TV. Finished workouts go
  into the member's history like on the phone. A gym TV (paired, anonymous) that opens the page
  is left alone.
- Google and Apple: turn the providers on in Supabase Auth (dashboard → Authentication →
  Providers; locally `supabase/config.jsonc`), add the site's address to the redirect allow list,
  then set `NEXT_PUBLIC_AUTH_PROVIDERS=google,apple` to show the buttons. GymDesk still decides
  access by email, so the Google or Apple email must match it (Apple: "Share My Email").
- Focus: coaches tag home workouts in the builder (Cardio, Strength, Core, Conditioning,
  Mobility, Full body, Striking). Tags are stored in the workout itself (`focus`), so each
  published version keeps its own; members filter by them on the phone and the TV.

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

## Signing in

Everyone signs in with email and password at `/`, choosing Member or Coach / Admin.
Email is sent only to confirm a new account and to reset a password. Supabase's standard
emails work as they are: their link comes back to `/login`, which finishes the job. Our own
templates also show a code to type in the app; using them live is optional.

- Templates: `supabase/templates/confirmation.html` and `recovery.html` (they show `{{ .Token }}`).
  Locally they're set in `supabase/config.jsonc`. To use them on the hosted project (this may need custom SMTP first), paste them into
  Authentication → Emails: "Confirm signup" and "Reset password".
- Local mail goes to Mailpit at http://127.0.0.1:54324.
- People who used to sign in by email link choose "Forgot password?" to set a password.
- Supabase's built-in sender allows only a few emails an hour. Set up custom SMTP
  (Resend, Postmark) before members start signing up.
