import "server-only";
import { env, hasKeys } from "@/lib/env";

/**
 * Cloudflare Turnstile server-side verification (siteverify). Every public form posts the widget
 * token; we verify it here before storing anything. Paired with a honeypot field on the client.
 *
 * Configuration rules:
 *   • secret key present            → token is mandatory and verified
 *   • secret key absent, production → forms are rejected (503) rather than silently unprotected
 *   • secret key absent, dev        → skipped so local development works without Cloudflare
 */

export type TurnstileResult =
  | { ok: true }
  | { ok: false; reason: "missing_token" | "invalid_token" | "not_configured" | "unreachable" };

function isTurnstileEnabled(): boolean {
  return hasKeys("TURNSTILE_SECRET_KEY");
}

export function turnstileSiteKey(): string | null {
  return env().NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? null;
}

export async function verifyTurnstile(token: string | undefined | null, ip: string): Promise<TurnstileResult> {
  if (!isTurnstileEnabled()) {
    return env().NODE_ENV === "production" ? { ok: false, reason: "not_configured" } : { ok: true };
  }
  if (!token || token.length < 10) return { ok: false, reason: "missing_token" };

  const body = new URLSearchParams();
  body.set("secret", env().TURNSTILE_SECRET_KEY as string);
  body.set("response", token);
  if (ip && ip !== "unknown") body.set("remoteip", ip);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body,
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, reason: "unreachable" };
    const data = (await res.json()) as { success?: boolean; "error-codes"?: string[] };
    if (data.success) return { ok: true };
    console.warn("[turnstile] verification failed", data["error-codes"]);
    return { ok: false, reason: "invalid_token" };
  } catch (err) {
    console.warn("[turnstile] siteverify unreachable", err);
    return { ok: false, reason: "unreachable" };
  }
}
