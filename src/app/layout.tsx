import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Providers, CustomCursor } from "@/components/Providers";
import { CanvasRoot } from "@/components/canvas/CanvasRoot";
import { AmbienceToggle } from "@/components/AmbienceToggle";
import { appUrl } from "@/lib/env";

/**
 * Share card: one static image, one static `metadata` export.
 *
 * This used to be an async `generateMetadata()` that read admin-editable copy and an image override
 * from the database on every request. That made the <head> depend on a DB round-trip, and the image
 * URL could be a relative path (resolved against whatever NEXT_PUBLIC_APP_URL happened to be) or an
 * arbitrary storage URL — the usual reasons a card fails to unfurl on some platforms. A static
 * export is resolved at build time and always lands in the initial <head>, which is where every
 * crawler (Facebook, LinkedIn, X, Slack, Discord, iMessage, WhatsApp, Telegram…) looks.
 *
 * The image is an ABSOLUTE https URL on purpose (scrapers do not resolve relative paths reliably).
 * It is the file at public/og-fallback.jpg: keep it a real JPEG, 1200x630, ideally under 300 KB.
 * To change the card, replace that file and redeploy; the platforms' own debuggers re-scrape it.
 */
const OG_IMAGE = "https://nemoscardshop.us/og-fallback.jpg";
const OG_TITLE = "Nemo's Card Shop | The Vault";
const OG_DESCRIPTION = "Forged to order. Real foil, real weight, real physics. Your JPEG deserves better.";

export const metadata: Metadata = {
  // Still needed: child pages set relative `alternates.canonical` (e.g. "/terms"), which resolve against this.
  metadataBase: new URL(appUrl()),
  title: "Nemo's Card Shop – Touch Grass. Touch Slabs.",
  description: "We turn your NFTs into museum-grade physical slabs: cracked ice, holo foil, vault-sealed. Spin one in 3D, pick a finish, and we print, seal and ship it. Not merch. Artifacts.",
  openGraph: {
    title: OG_TITLE,
    description: OG_DESCRIPTION,
    siteName: "Nemo's Card Shop",
    type: "website",
    images: [
      {
        url: OG_IMAGE,
        width: 1200,
        height: 630,
        type: "image/jpeg",
        alt: "Nemo's Card Shop: the vault",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: OG_TITLE,
    description: OG_DESCRIPTION,
    images: [OG_IMAGE],
  },
  // Site icons: a static set served from the site root (public/), not admin-editable (see "Site icons"
  // in the README). The ICO also covers browsers that request /favicon.ico unprompted; the SVG is for
  // browsers that support it; the PNGs are the fallbacks; the 180x180 PNG is what iOS uses for
  // "Add to Home Screen".
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "16x16 32x32 48x48" },
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/favicon-32x32.png", type: "image/png", sizes: "32x32" },
      { url: "/favicon-96x96.png", type: "image/png", sizes: "96x96" },
      { url: "/favicon-16x16.png", type: "image/png", sizes: "16x16" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180" }],
  },
  manifest: "/site.webmanifest",
  applicationName: "Nemo's Card Shop",
  other: { "apple-mobile-web-app-title": "Nemo's" },
};

/**
 * Browser chrome colour (address bar on mobile, the PWA title bar). Same value as the page
 * background (`bg-[#080808]` on <body>) and as `theme_color` / `background_color` in
 * public/site.webmanifest; tests/site-icons.test.ts keeps the three in step.
 */
export const viewport: Viewport = {
  themeColor: "#080808",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full">
      <head>
        {/* All fonts (Syne, Manrope, Mona Sans) are self-hosted, see globals.css */}
        {/* The three faces every page paints above the fold. Font preloads must be crossorigin even when same-origin. */}
        <link rel="preload" href="/fonts/syne/syne-latin-wght-normal.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <link rel="preload" href="/fonts/manrope/manrope-latin-wght-normal.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <link rel="preload" href="/fonts/mona-sans/mona-sans-latin-wght-normal.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <style>{`
          :root {
            --font-display: 'Syne', sans-serif;
            --font-body: 'Manrope', 'Manrope Fallback', ui-sans-serif, system-ui, sans-serif;
            --font-mono: 'Mona Sans', 'Mona Sans Fallback', ui-sans-serif, system-ui, sans-serif;
          }
        `}</style>
      </head>
      <body className="min-h-full flex flex-col bg-[#080808] text-[#F5F3EF] overflow-x-hidden">
        <Providers>
          <CanvasRoot />
          <CustomCursor />
          {/* Root-level so the background loop survives any in-site navigation; see lib/ambience.ts */}
          <AmbienceToggle />
          <div className="grain" />
          <div className="scroll-progress" id="scroll-progress" />
          {children}
        </Providers>
      </body>
    </html>
  );
}
