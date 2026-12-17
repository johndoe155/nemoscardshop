"use client";

import { useEffect, useState } from "react";
import { defaultClaimValues } from "@/lib/site/registry";
import { mediaUrl, setSiteMediaMap } from "@/lib/site/media";

export interface SiteContent {
  /** Claim key -> current value (defaults merged in). */
  claims: Record<string, string>;
  /** Default public path -> override URL (only overridden slots are present). */
  media: Record<string, string>;
  /** Resolve a default path to the active media URL (falls back to the default). */
  mediaUrl: (path: string) => string;
  /** True once the server copy has been applied. */
  loaded: boolean;
}

interface WireShape {
  claims?: Record<string, string>;
  media?: Record<string, string>;
}

let cache: SiteContent | null = null;
let inflight: Promise<SiteContent> | null = null;

async function load(): Promise<SiteContent> {
  const defaults = defaultClaimValues();
  try {
    const res = await fetch("/api/site-content", { headers: { accept: "application/json" } });
    const data = (await res.json().catch(() => null)) as WireShape | null;
    if (res.ok && data) {
      const claims = { ...defaults, ...(data.claims ?? {}) };
      const media = data.media ?? {};
      setSiteMediaMap(media);
      return { claims, media, mediaUrl, loaded: true };
    }
  } catch {
    // Network hiccup: the site must keep rendering with the baked-in defaults.
  }
  setSiteMediaMap(null);
  return { claims: defaults, media: {}, mediaUrl, loaded: true };
}

/** Shared fetch with module-level dedupe — every consumer on the page awaits the same request. */
function loadSiteContent(): Promise<SiteContent> {
  if (cache) return Promise.resolve(cache);
  if (!inflight) {
    inflight = load().then((content) => {
      cache = content;
      return content;
    });
  }
  return inflight;
}

/**
 * Site-wide editable content (see /admin/content). Until the fetch resolves, callers see the
 * built-in defaults — which are the values currently live on the site — so first paint is stable.
 */
export function useSiteContent(): SiteContent {
  const [state, setState] = useState<SiteContent>(
    () => cache ?? { claims: defaultClaimValues(), media: {}, mediaUrl, loaded: false }
  );

  useEffect(() => {
    let live = true;
    loadSiteContent().then((content) => {
      if (live) setState(content);
    });
    return () => {
      live = false;
    };
  }, []);

  return state;
}

/** Claims only, with defaults merged — the common case for copy slots. */
export function useSiteClaims(): Record<string, string> {
  return useSiteContent().claims;
}
