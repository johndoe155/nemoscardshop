import { after } from "next/server";
import { assertRateLimit } from "@/lib/rateLimit";
import { createMessage } from "@/lib/db/messages";
import { sendContactNotification } from "@/lib/email/send";
import { hashIp } from "@/lib/auth/magicLink";
import { verifyTurnstile } from "@/lib/turnstile";
import { ApiError, badRequest, getClientIp, ok, parse, readJson, route, serviceUnavailable } from "@/lib/api/http";
import { contactSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** POST /api/contact — support / general messages; stored, then Nemo is notified. */
export const POST = route(async (req) => {
  const ip = getClientIp(req);
  const body = parse(contactSchema, await readJson(req));
  if (body.website) throw badRequest("Please check the highlighted fields", { _form: "Submission rejected" });
  await assertRateLimit("form", ip, body.email);

  const turnstile = await verifyTurnstile(body.turnstileToken, ip);
  if (!turnstile.ok) {
    if (turnstile.reason === "not_configured") throw serviceUnavailable("Spam protection is not configured on this deployment");
    if (turnstile.reason === "unreachable") throw new ApiError(503, "Spam check is unavailable, please try again", "turnstile_unreachable");
    throw badRequest("Please check the highlighted fields", { turnstile: "Please complete the spam check" });
  }

  const row = await createMessage({
    name: body.name,
    email: body.email,
    orderNumber: body.orderNumber ? body.orderNumber.toUpperCase() : null,
    subject: body.subject || null,
    message: body.message,
    ipHash: await hashIp(ip).catch(() => null),
    userAgent: (req.headers.get("user-agent") ?? "").slice(0, 300) || null,
  });

  after(async () => {
    await sendContactNotification({
      id: row.id,
      name: row.name,
      email: row.email,
      order_number: row.order_number,
      subject: row.subject,
      message: row.message,
    }).catch((err) => console.error("[contact] notification failed", err));
  });

  return ok({ ok: true, reference: row.id.slice(0, 8).toUpperCase() });
});
