import { assertRateLimit } from "@/lib/rateLimit";
import { findAdminByEmail } from "@/lib/db/admins";
import { issueMagicLink } from "@/lib/auth/magicLink";
import { verifyTurnstile } from "@/lib/turnstile";
import { after } from "next/server";
import { flushEmailOutbox } from "@/lib/email/deliver";
import { ApiError, badRequest, getClientIp, ok, parse, readJson, route, serviceUnavailable } from "@/lib/api/http";
import { magicLinkSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/auth/magic-link — requests a single-use sign-in link.
 * Always answers 200 with the same body so the endpoint can't be used to discover admin emails;
 * the link only goes out when the address is on the allowlist.
 */
export const POST = route(async (req) => {
  const ip = getClientIp(req);
  const body = parse(magicLinkSchema, await readJson(req));
  if (body.website) throw badRequest("Please check the highlighted fields", { _form: "Submission rejected" });
  await assertRateLimit("auth", ip, body.email);

  const turnstile = await verifyTurnstile(body.turnstileToken, ip);
  if (!turnstile.ok) {
    if (turnstile.reason === "not_configured") throw serviceUnavailable("Spam protection is not configured on this deployment");
    if (turnstile.reason === "unreachable") throw new ApiError(503, "Spam check is unavailable, please try again", "turnstile_unreachable");
    throw badRequest("Please check the highlighted fields", { turnstile: "Please complete the spam check" });
  }

  const admin = await findAdminByEmail(body.email).catch((err) => {
    console.error("[auth] admin lookup failed", err);
    return null;
  });

  if (admin && admin.is_active) {
    after(async () => {
      await issueMagicLink(admin, ip).catch((err) => console.error("[auth] magic link failed", err));
      await flushEmailOutbox().catch((err) => console.error("[auth] outbox flush failed", err));
    });
  }

  return ok({ ok: true, message: "If that address is on the team allowlist, a sign-in link is on its way." });
});
