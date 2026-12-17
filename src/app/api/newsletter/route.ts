import { assertRateLimit } from "@/lib/rateLimit";
import { upsertPendingSubscriber } from "@/lib/db/subscribers";
import { sendNewsletterConfirmation } from "@/lib/email/send";
import { hashIp } from "@/lib/auth/magicLink";
import { verifyTurnstile } from "@/lib/turnstile";
import { appUrl } from "@/lib/env";
import { randomToken, sha256Hex } from "@/lib/tokens";
import { ApiError, badRequest, getClientIp, ok, parse, readJson, route, serviceUnavailable } from "@/lib/api/http";
import { newsletterSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CONFIRM_TTL_HOURS = 48;

/**
 * POST /api/newsletter — step 1 of double opt-in. Stores a `pending` subscriber with a hashed
 * confirmation token and emails the confirmation link. The response is identical whether the
 * address is new, pending or already confirmed, so the endpoint can't enumerate subscribers.
 *
 * Two tokens are minted per attempt:
 *   • confirm token     — single use, 48 hours, only ever in the confirm link.
 *   • unsubscribe token — lives as long as the subscriber, is in the footer of every email, and is
 *                         what /unsubscribe consumes. Previously the "unsubscribe" link pointed at
 *                         the confirm endpoint, so clicking it CONFIRMED the address.
 */
export const POST = route(async (req) => {
  const ip = getClientIp(req);
  const body = parse(newsletterSchema, await readJson(req));
  if (body.website) throw badRequest("Please check the highlighted fields", { _form: "Submission rejected" });
  await assertRateLimit("form", ip, body.email);

  const turnstile = await verifyTurnstile(body.turnstileToken, ip);
  if (!turnstile.ok) {
    if (turnstile.reason === "not_configured") throw serviceUnavailable("Spam protection is not configured on this deployment");
    if (turnstile.reason === "unreachable") throw new ApiError(503, "Spam check is unavailable, please try again", "turnstile_unreachable");
    throw badRequest("Please check the highlighted fields", { turnstile: "Please complete the spam check" });
  }

  const confirmToken = randomToken(24);
  const confirmTokenHash = await sha256Hex(confirmToken);
  const unsubscribeToken = randomToken(24);
  const unsubscribeTokenHash = await sha256Hex(unsubscribeToken);

  const result = await upsertPendingSubscriber({
    email: body.email,
    tokenHash: confirmTokenHash,
    tokenExpiresAt: new Date(Date.now() + CONFIRM_TTL_HOURS * 3600_000).toISOString(),
    unsubscribeTokenHash,
    source: body.source ?? "footer",
    ipHash: await hashIp(ip).catch(() => null),
    userAgent: (req.headers.get("user-agent") ?? "").slice(0, 300) || null,
  });

  if (result.kind !== "already_confirmed") {
    const confirmUrl = `${appUrl()}/newsletter/confirm?token=${confirmToken}`;
    // The unsubscribe link is its own endpoint — never the confirm page — and the long-lived token
    // is sealed rather than written into the stored message body.
    await sendNewsletterConfirmation({ to: body.email, confirmUrl, unsubscribeToken, tokenHash: confirmTokenHash });
  }

  return ok({ ok: true, status: "pending" });
});
