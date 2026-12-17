"use client";

import { useEffect, useState } from "react";

/** Public, non-secret feature flags from /api/config (cached per page load). */
export interface PublicConfig {
  turnstileSiteKey: string | null;
  turnstileEnabled: boolean;
  checkoutEnabled: boolean;
  stripeMode: "test" | "live";
  storageEnabled: boolean;
  emailEnabled: boolean;
  environment: string;
  production: boolean;
}

let cache: PublicConfig | null = null;
let inflight: Promise<PublicConfig | null> | null = null;

export function loadPublicConfig(): Promise<PublicConfig | null> {
  if (cache) return Promise.resolve(cache);
  if (!inflight) {
    inflight = fetch("/api/config", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<PublicConfig>) : null))
      .then((cfg) => {
        cache = cfg;
        return cfg;
      })
      .catch(() => null);
  }
  return inflight;
}

export function usePublicConfig(): PublicConfig | null {
  const [config, setConfig] = useState<PublicConfig | null>(cache);
  useEffect(() => {
    let alive = true;
    loadPublicConfig().then((cfg) => {
      if (alive) setConfig(cfg);
    });
    return () => {
      alive = false;
    };
  }, []);
  return config;
}

/** Public shop settings (production-time range, support address, response promise). */
export interface PublicSettings {
  productionDaysMin: number;
  productionDaysMax: number;
  partnershipResponseHours: number;
  supportEmail: string;
}

let settingsCache: PublicSettings | null = null;
let settingsInflight: Promise<PublicSettings | null> | null = null;

/**
 * Loads the public shop settings once per page load.
 *
 * OrderStatus, TrackLookup and Partnerships each used to fetch `/api/settings` on their own mount,
 * so one visit to the home page made three identical requests. The value is public, identical for
 * every visitor and changes only when an admin saves the settings, so it is cached at module level
 * exactly like `loadPublicConfig`. A failed load is NOT cached: the next mount retries.
 */
export function loadPublicSettings(): Promise<PublicSettings | null> {
  if (settingsCache) return Promise.resolve(settingsCache);
  if (!settingsInflight) {
    settingsInflight = fetch("/api/settings", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<PublicSettings>) : null))
      .then((settings) => {
        settingsCache = settings;
        return settings;
      })
      .catch(() => null)
      .finally(() => {
        settingsInflight = null;
      });
  }
  return settingsInflight;
}

export function usePublicSettings(): PublicSettings | null {
  const [settings, setSettings] = useState<PublicSettings | null>(settingsCache);
  useEffect(() => {
    let alive = true;
    loadPublicSettings().then((loaded) => {
      if (alive) setSettings(loaded);
    });
    return () => {
      alive = false;
    };
  }, []);
  return settings;
}
