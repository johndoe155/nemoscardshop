import { z } from "zod";
import { assertRateLimit } from "@/lib/rateLimit";
import { confirmNewsletter, unsubscribeNewsletter } from "@/lib/newsletter";
import { badRequest, getClientIp, ok, route } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * GET /api/newsletter/confirm?token=…            → double opt-in, step 2
 * GET /api/newsletter/confirm?token=…&unsubscribe=1 → unsubscribe
 *
 * Both pages (`/newsletter/confirm` and `/unsubscribe`) call this. The route used to hand the RAW
 * token straight to `confirmSubscriber` / `unsubscribeByToken`, which look the token up by its
 * SHA-256 — so nothing ever matched: every confirmation link answered "invalid or expired" (nobody
 * could subscribe, and the Klaviyo/Mailchimp sync never ran) and every unsubscribe link did the
 * same. Hashing now happens once, in `src/lib/newsletter.ts`, so neither path can forget it.
 *
 * Behaviour:
 *   • token is a raw hex string; only its SHA-256 is stored (hashing happens in `src/lib/newsletter.ts`).
 *   • confirm  → status `confirmed`, then the provider sync runs (failure does NOT fail the
 *                confirmation: the subscriber is recorded and the sync is retried by cron).
 *   • unsub    → status `unsubscribed` and the provider suppression is pushed, so the person really
 *                stops receiving campaigns. Idempotent: a second click reports success.
 *   • Anything invalid answers 400 with a human message and no detail about which part was wrong.
 *
 * GET is intentional: this is the link people click in an email. It mutates state, so it is rate
 * limited per IP and per token, and the response is never cached. One-click unsubscribe (RFC 8058)
 * is a POST and lives at /api/newsletter/unsubscribe.
 */

const querySchema = z.object({
  token: z.string().trim().regex(/^[a-f0-9]{32,128}$/i, "That link looks incomplete"),
  /** `1` / `true` / `yes` all mean unsubscribe. */
  unsubscribe: z
    .string()
    .optional()
    .transform((v) => ["1", "true", "yes"].includes((v ?? "").toLowerCase())),
});

export const GET = route(async (req) => {
  const ip = getClientIp(req);
  const url = new URL(req.url);
  const parsed = querySchema.safeParse({
    token: url.searchParams.get("token") ?? "",
    unsubscribe: url.searchParams.get("unsubscribe") ?? undefined,
  });
  if (!parsed.success) throw badRequest("That newsletter link is invalid or has expired.");
  const { token, unsubscribe } = parsed.data;

  // Keyed on the token as well as the IP, so rotating IPs cannot grind tokens.
  await assertRateLimit("form", ip, token);

  if (unsubscribe) {
    const result = await unsubscribeNewsletter(token, "email_link");
    if (!result.ok) throw badRequest("That unsubscribe link is invalid or has expired.");
    return ok({ ok: true, status: "unsubscribed", already: result.already, email: result.email });
  }

  const result = await confirmNewsletter(token);
  if (!result.ok) throw badRequest("That confirmation link is invalid or has expired.");
  return ok({ ok: true, status: "confirmed", already: result.already, email: result.email });
});
