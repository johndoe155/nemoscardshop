import { assertRateLimit } from "@/lib/rateLimit";
import { unsubscribeWaitlistByToken } from "@/lib/db/inventory";
import { readUnsubscribeToken } from "@/lib/unsubscribeToken";
import { badRequest, getClientIp, ok, route } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * /api/inventory/waitlist/unsubscribe?token=…
 *
 *   GET  — the page at /unsubscribe/waitlist calls this when a person clicks the link in a
 *          waitlist email.
 *   POST — RFC 8058 one-click unsubscribe. `List-Unsubscribe` in the join confirmation and in every
 *          back-in-stock email points here, so the built-in "unsubscribe" button in Gmail, Outlook,
 *          Yahoo and Apple Mail actually works.
 *
 * Before this route, `inventory_waitlist.unsubscribed_at` was a column nothing ever wrote: the
 * sweep read it, no email offered a way to set it, and "we'll email you the moment it's back" had
 * no exit.
 */
async function handle(req: Request) {
  const ip = getClientIp(req);
  const token = await readUnsubscribeToken(req);
  if (!token) throw badRequest("That unsubscribe link is invalid or has expired.");
  await assertRateLimit("unsubscribe", ip, token);

  const result = await unsubscribeWaitlistByToken(token);
  if (result.kind === "invalid") throw badRequest("That unsubscribe link is invalid or has expired.");

  return ok({ ok: true, status: "unsubscribed", already: result.kind === "already_unsubscribed", email: result.email });
}

export const GET = route(handle);
export const POST = route(handle);
