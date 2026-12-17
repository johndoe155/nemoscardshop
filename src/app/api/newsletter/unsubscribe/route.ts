import { assertRateLimit } from "@/lib/rateLimit";
import { unsubscribeNewsletter } from "@/lib/newsletter";
import { readUnsubscribeToken } from "@/lib/unsubscribeToken";
import { badRequest, getClientIp, ok, route } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/newsletter/unsubscribe?token=… — RFC 8058 one-click unsubscribe.
 *
 * `List-Unsubscribe` in every newsletter email points HERE (with `List-Unsubscribe-Post:
 * List-Unsubscribe=One-Click`), which is what Gmail, Outlook, Yahoo and Apple Mail POST to when a
 * recipient hits the built-in "unsubscribe" button. It used to point at the GET-only unsubscribe
 * page, so the request got a 405 and the person stayed subscribed — a CAN-SPAM / GDPR failure that
 * the mail providers themselves flag.
 *
 * The body is whatever the provider sends (`List-Unsubscribe=One-Click`); the token is in the URL.
 * A 2xx is the acknowledgement — these clients do not render a page.
 */
export const POST = route(async (req) => {
  const ip = getClientIp(req);
  const token = await readUnsubscribeToken(req);
  if (!token) throw badRequest("That unsubscribe link is invalid or has expired.");

  // Keyed on the token as well as the IP, so rotating IPs cannot grind tokens — and generous
  // enough that a provider's shared outbound IPs are not rate-limited out of unsubscribing people.
  await assertRateLimit("unsubscribe", ip, token);

  const result = await unsubscribeNewsletter(token, "one_click");
  if (!result.ok) throw badRequest("That unsubscribe link is invalid or has expired.");

  return ok({ ok: true, status: "unsubscribed", already: result.already });
});
