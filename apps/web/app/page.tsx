import Link from "next/link";

export default function Home() {
  return (
    <main className="page">
      <p className="brand">KAOSMT</p>
      <h1>Training app</h1>
      <ul className="links">
        <li>
          <Link href="/coach">Coach</Link>
          <span className="muted"> sign in, save workouts, pair TVs and put a workout on a room’s TV</span>
        </li>
        <li>
          <Link href="/remote">Phone remote</Link>
          <span className="muted"> for the coach during class: pick a workout, start it, pause, skip, add time</span>
        </li>
        <li>
          <Link href="/app">Member app</Link>
          <span className="muted"> for members training at home: sign in with your GymDesk email</span>
        </li>
        <li>
          <Link href="/tv/home">Member’s own TV</Link>
          <span className="muted"> open on a smart TV at home; it shows a code to type in the member app</span>
        </li>
        <li>
          <Link href="/tv">TV screen</Link>
          <span className="muted"> open this on the gym TV; it shows a pairing code the first time</span>
        </li>
        <li>
          <Link href="/paste">Paste a workout</Link>
          <span className="muted"> as text or JSON</span>
        </li>
        <li>
          <Link href="/tv/local?speed=10">Offline TV at 10× speed</Link>
          <span className="muted"> runs the workout saved in this browser, no network needed</span>
        </li>
      </ul>
    </main>
  );
}
