import type { MetadataRoute } from "next";
import { appUrl } from "@/lib/env";

/**
 * robots.txt.
 *
 * There was none, so crawlers were free to index `/admin`, `/api` and the tokenised pages
 * (`/unsubscribe?token=…`, `/track/<order>`). Two of those are outright dangerous to index: a
 * magic link / unsubscribe token in a public search result is a working credential, and an order
 * page carries a customer's address. `noindex` headers on those routes are the real defence (see
 * `middleware`/route headers); this is the crawler-facing complement.
 */
export default function robots(): MetadataRoute.Robots {
  const base = appUrl();
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/admin", "/admin/", "/api/", "/unsubscribe", "/checkout", "/checkout/", "/newsletter/confirm", "/track", "/track/"],
      },
    ],
    sitemap: `${base}/sitemap.xml`,
    host: base,
  };
}
