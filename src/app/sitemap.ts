import type { MetadataRoute } from "next";
import { appUrl } from "@/lib/env";

/**
 * sitemap.xml — the public, indexable surface only.
 *
 * Deliberately absent: `/admin/**`, `/api/**`, `/checkout`, `/track/**`, `/unsubscribe` and
 * `/newsletter/confirm`. Every one of those either requires a session or carries a token/customer
 * data in the URL; a search engine that crawled them would publish working links.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const base = appUrl();
  const now = new Date();
  const pages: Array<{ path: string; priority: number; changeFrequency: MetadataRoute.Sitemap[number]["changeFrequency"] }> = [
    { path: "/", priority: 1, changeFrequency: "weekly" },
    // Stock is what a search visitor is actually looking for; it changes when an order is paid.
    { path: "/shop", priority: 0.9, changeFrequency: "daily" },
    { path: "/contact", priority: 0.5, changeFrequency: "yearly" },
    { path: "/privacy", priority: 0.4, changeFrequency: "yearly" },
    { path: "/terms", priority: 0.4, changeFrequency: "yearly" },
    { path: "/shipping-returns", priority: 0.5, changeFrequency: "yearly" },
    { path: "/ip-policy", priority: 0.4, changeFrequency: "yearly" },
  ];
  return pages.map((page) => ({
    url: `${base}${page.path}`,
    lastModified: now,
    changeFrequency: page.changeFrequency,
    priority: page.priority,
  }));
}
