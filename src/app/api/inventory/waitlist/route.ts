import { z } from "zod";
import { assertRateLimit } from "@/lib/rateLimit";
import { availableUnits, getInventoryItem, joinWaitlist } from "@/lib/db/inventory";
import { verifyTurnstile } from "@/lib/turnstile";
import { sendWaitlistConfirmation } from "@/lib/email/send";
import { ApiError, badRequest, getClientIp, ok, parse, readJson, route, serviceUnavailable } from "@/lib/api/http";
import { emailSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  itemId: z.string().uuid(),
  email: emailSchema,
  turnstileToken: z.string().min(1).optional(),
  website: z.string().max(200).optional(),
});

/**
 * POST /api/inventory/waitlist — "tell me when it's back".
 *
 * Implements the `waitlist_open` / `waitlist_count` promise the schema has always carried but
 * nothing served. Guardrails: the item must exist, be published, and genuinely be unavailable — a
 * waitlist on in-stock items is just a mailing-list harvest.
 */
export const POST = route(async (req) => {
  const ip = getClientIp(req);
  const body = parse(schema, await readJson(req));
  if (body.website && body.website.length > 0) throw badRequest("Please check the highlighted fields", { _form: "Submission rejected" });

  await assertRateLimit("form", ip, body.email);

  const turnstile = await verifyTurnstile(body.turnstileToken, ip);
  if (!turnstile.ok) {
    if (turnstile.reason === "not_configured") throw serviceUnavailable("The waitlist is not available right now");
    if (turnstile.reason === "unreachable") throw new ApiError(503, "Spam check is unavailable, please try again", "turnstile_unreachable");
    throw badRequest("Please complete the spam check", { turnstile: "Complete the spam check" });
  }

  const item = await getInventoryItem(body.itemId);
  if (!item || !item.published) throw badRequest("That piece is no longer listed");
  if (!item.waitlist_open) throw badRequest(`${item.title} isn't taking waitlist signups`);
  if ((await availableUnits(item)) > 0) throw badRequest(`${item.title} is in stock, so you can order it right now`);

  const result = await joinWaitlist(item.id, body.email);
  if (result.joined && result.unsubscribeToken) {
    // Best-effort acknowledgement; the address is already stored, so a mail failure loses nothing.
    // The token is what makes the opt-out link (and the one-click header) in this and every later
    // back-in-stock email work.
    await sendWaitlistConfirmation(item.title, body.email, result.unsubscribeToken).catch((err) =>
      console.error("[waitlist] confirmation failed", err)
    );
  }

  // Never disclose whether the address was already on the list beyond what the person needs.
  return ok({
    ok: true,
    alreadyOnList: result.alreadyOnList,
    message: result.alreadyOnList
      ? "You're already on the list for this piece."
      : "You're on the list. We'll email you the moment it's back.",
  });
});
