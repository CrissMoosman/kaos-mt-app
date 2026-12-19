import Link from "next/link";

export default function Home() {
  return (
    <main className="page">
      <p className="brand">KAOSMT</p>
      <h1>Training app: week 1 build</h1>
      <p className="muted">
        The timer engine, paste import and the gym TV screen. Workouts are kept in this browser until Supabase
        is connected.
      </p>
      <ul className="links">
        <li>
          <Link href="/tv">TV screen</Link>
          <span className="muted"> runs the saved workout (your 23-minute example by default)</span>
        </li>
        <li>
          <Link href="/tv?speed=10">TV screen at 10× speed</Link>
          <span className="muted"> to check transitions and sounds quickly</span>
        </li>
        <li>
          <Link href="/paste">Paste a workout</Link>
          <span className="muted"> and send it to the TV</span>
        </li>
      </ul>
    </main>
  );
}
