"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Cloudflare Turnstile widget (explicit render, dark theme, only visible when a challenge is
 * required). Rendered only when the server reports a site key via /api/config.
 */

interface TurnstileApi {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptPromise: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if (typeof window === "undefined") return Promise.reject(new Error("no window"));
  if (window.turnstile) return Promise.resolve();
  if (!scriptPromise) {
    scriptPromise = new Promise<void>((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true;
      s.defer = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error("Turnstile failed to load"));
      document.head.appendChild(s);
    });
  }
  return scriptPromise;
}

export interface TurnstileProps {
  siteKey: string;
  onToken: (token: string) => void;
  onExpire?: () => void;
  onError?: () => void;
  className?: string;
  /** Bump to force a fresh challenge (e.g. after a failed submit). */
  resetKey?: number;
}

export function Turnstile({ siteKey, onToken, onExpire, onError, className = "min-h-[65px]", resetKey = 0 }: TurnstileProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const handlers = useRef({ onToken, onExpire, onError });
  useEffect(() => {
    handlers.current = { onToken, onExpire, onError };
  }, [onToken, onExpire, onError]);

  useEffect(() => {
    let alive = true;
    loadScript()
      .then(() => {
        if (!alive || !containerRef.current || !window.turnstile) return;
        if (widgetId.current) {
          window.turnstile.remove(widgetId.current);
          widgetId.current = null;
        }
        widgetId.current = window.turnstile.render(containerRef.current, {
          sitekey: siteKey,
          theme: "dark",
          appearance: "interaction-only",
          size: "normal",
          callback: (token: string) => handlers.current.onToken(token),
          "expired-callback": () => handlers.current.onExpire?.(),
          "error-callback": () => {
            handlers.current.onError?.();
            return true;
          },
        });
      })
      .catch(() => handlers.current.onError?.());
    return () => {
      alive = false;
      if (widgetId.current && window.turnstile) {
        window.turnstile.remove(widgetId.current);
        widgetId.current = null;
      }
    };
  }, [siteKey, resetKey]);

  return <div ref={containerRef} className={className} />;
}

/** Cloudflare tokens are single-use and live for five minutes; four is the safe working limit. */
const TOKEN_LIFETIME_MS = 4 * 60_000;
/** How long a caller waits for a fresh challenge before giving up. */
const REFRESH_TIMEOUT_MS = 30_000;

/**
 * Token bookkeeping for a page that makes MORE THAN ONE Turnstile-protected request.
 *
 * A token is spent the moment the server verifies it, so a flow that verifies twice (mint an upload
 * URL, then register the uploaded artwork) needs two. This hook hands out a token that has not been
 * sent anywhere yet (`take`) and, when there is none, resets the widget and resolves with the next
 * token it issues (`refresh`). The widget still renders from the same values it always did:
 * `resetKey`, `onToken`, `onExpire`, `onError`.
 */
export function useTurnstileToken() {
  const [token, setToken] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const tokenRef = useRef("");
  const issuedAt = useRef(0);
  const waiters = useRef<((value: string | null) => void)[]>([]);

  const settle = useCallback((value: string | null) => {
    const pending = waiters.current;
    waiters.current = [];
    for (const resolve of pending) resolve(value);
  }, []);

  const onToken = useCallback(
    (next: string) => {
      tokenRef.current = next;
      issuedAt.current = Date.now();
      setToken(next);
      settle(next);
    },
    [settle]
  );

  const clear = useCallback(() => {
    tokenRef.current = "";
    issuedAt.current = 0;
    setToken("");
    settle(null);
  }, [settle]);

  useEffect(() => () => settle(null), [settle]);

  /** An unused token that is still inside its lifetime, or null. Consumes it. */
  const take = useCallback((): string | null => {
    const current = tokenRef.current;
    if (!current || Date.now() - issuedAt.current > TOKEN_LIFETIME_MS) return null;
    tokenRef.current = "";
    issuedAt.current = 0;
    setToken("");
    return current;
  }, []);

  /** Resets the widget and resolves with its next token, or null on expiry / error / timeout. */
  const refresh = useCallback((): Promise<string | null> => {
    tokenRef.current = "";
    issuedAt.current = 0;
    setToken("");
    setResetKey((key) => key + 1);
    return new Promise((resolve) => {
      const wrapped = (value: string | null) => {
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => {
        waiters.current = waiters.current.filter((waiter) => waiter !== wrapped);
        resolve(null);
      }, REFRESH_TIMEOUT_MS);
      waiters.current.push(wrapped);
    });
  }, []);

  return { token, resetKey, onToken, onExpire: clear, onError: clear, take, refresh, clear };
}
