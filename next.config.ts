import type { NextConfig } from "next";

/**
 * Server runtime (Next.js default on Vercel).
 *
 * `output: "export"` was removed on purpose: a static export has no route handlers, no server
 * components with data access, no webhooks and no middleware — none of the shop's backend
 * (checkout, order lookup, admin, forms) can run from a static bundle. With the server runtime,
 * everything under src/app/api deploys as serverless functions, the admin + legal pages render on
 * the server, and next/image optimisation becomes available.
 */

/**
 * Content-Security-Policy.
 *
 * The shop had NONE — no CSP, no HSTS, no X-Frame-Options, no Referrer-Policy — so any injected
 * script (a compromised dependency, a stored payload in a gallery caption, an XSS in a form) ran
 * with full access to the session cookie and the customer's checkout page, and the admin could be
 * framed and clickjacked.
 *
 * Notes on the directives that look unusual:
 *   • `script-src 'unsafe-inline'` is required by Next's inline bootstrap script; moving to
 *     nonces would force every page dynamic, and this shop's marketing pages are static. All other
 *     inline execution is blocked.
 *   • `frame-ancestors 'none'` stops clickjacking of `/admin`; `frame-src` still allows the
 *     Stripe/Turnstile iframes the site legitimately embeds.
 *   • `connect-src` covers Supabase (storage + realtime), Stripe, Cloudflare Turnstile, Alchemy and
 *     the IPFS gateways the artwork picker talks to.
 *   • `upgrade-insecure-requests` keeps accidental http:// asset URLs from downgrading the page.
 *   • `'wasm-unsafe-eval'` is the narrow form of `unsafe-eval` for WebAssembly only. The Rapier
 *     physics engine (`@dimforge/rapier3d-compat`) and three's DRACO/KTX decoders instantiate WASM,
 *     and without this they fail to load and the 3D scenes render nothing. `wasm-unsafe-eval` does
 *     NOT re-open `eval()`/`new Function()`, which is the thing the CSP is here to block.
 */
const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self' https://checkout.stripe.com",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://js.stripe.com https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "frame-src 'self' https://js.stripe.com https://hooks.stripe.com https://checkout.stripe.com https://challenges.cloudflare.com",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.stripe.com https://challenges.cloudflare.com https://*.alchemy.com https://*.g.alchemy.com https://ipfs.io https://dweb.link https://arweave.net",
  "manifest-src 'self'",
  "upgrade-insecure-requests",
].join("; ");

/** Applied to every response. Kept in one place so the CSP above can't drift from the rest. */
const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: CSP },
  // HSTS: two years, subdomains included, preload-eligible. Vercel terminates TLS for us.
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Nothing on this site needs these device APIs; deny them outright.
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(self \"https://checkout.stripe.com\"), usb=(), interest-cohort=()" },
  // Cross-origin isolation for the window handles we DO pass (Stripe checkout opens a popup).
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  { key: "X-DNS-Prefetch-Control", value: "on" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  images: {
    // Only hosts we actually serve art from. Customer artwork is proxied through our own signed
    // URLs (Supabase Storage), NFT previews come from Alchemy / IPFS gateways.
    remotePatterns: [
      { protocol: "https", hostname: "**.supabase.co" },
      { protocol: "https", hostname: "nftmedia.paragraph.xyz" },
      { protocol: "https", hostname: "**.alchemy.com" },
      // IPFS gateways the NFT lookup resolves ipfs:// media through.
      { protocol: "https", hostname: "ipfs.io" },
      { protocol: "https", hostname: "dweb.link" },
      // Arweave gateway for ar:// media (some generative collections publish permanent assets there).
      { protocol: "https", hostname: "arweave.net" },
    ],
  },
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      // Lets webmail load the brand fonts for transactional email. Adds a header; hosting is unchanged.
      { source: "/fonts/:path*", headers: [{ key: "Access-Control-Allow-Origin", value: "*" }] },
      // Tokenised and session-bearing routes must never be indexed or cached by a shared proxy.
      // `noindex` here is the real defence (robots.txt only asks politely); `no-store` keeps an
      // unsubscribe token or an order lookup out of Vercel's edge cache and any intermediate proxy.
      {
        source: "/admin/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "Cache-Control", value: "private, no-store, max-age=0" },
        ],
      },
      {
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "private, no-store, max-age=0" }],
      },
      {
        source: "/unsubscribe",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" }, { key: "Referrer-Policy", value: "no-referrer" }],
      },
      {
        source: "/newsletter/confirm",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" }, { key: "Referrer-Policy", value: "no-referrer" }],
      },
      {
        source: "/track/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" }, { key: "Referrer-Policy", value: "no-referrer" }],
      },
      {
        source: "/checkout/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }, { key: "Cache-Control", value: "private, no-store, max-age=0" }],
      },
    ];
  },
};

export default nextConfig;
