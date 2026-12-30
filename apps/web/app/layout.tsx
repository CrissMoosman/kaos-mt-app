import type { Metadata, Viewport } from "next";
import "./globals.css";
import { LAYOUT_SCRIPT } from "@/lib/layout";
import { TvRemote } from "@/components/tv/TvRemote";

export const metadata: Metadata = {
  title: "KAOSMT Training",
  description: "Workout builder and gym TV timer for KAOSMT",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#000000",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The head script sets data-layout before React loads, so tell React it's expected.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: LAYOUT_SCRIPT }} />
      </head>
      <body>
        {children}
        <TvRemote />
      </body>
    </html>
  );
}
