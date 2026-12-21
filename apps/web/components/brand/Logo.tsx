import logo from "@/assets/kaos-logo.png";

/**
 * The KAOS shield. A static import, so the file lands in /_next/static and the
 * member app's service worker keeps it for offline use.
 */
export function Logo(props: { size?: number; className?: string }) {
  const size = props.size ?? 40;
  return <img src={logo.src} width={size} height={size} alt="KAOS" className={props.className ?? "logo"} />;
}
