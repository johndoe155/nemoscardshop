import { after } from "next/server";
import { assertRateLimit } from "@/lib/rateLimit";
import { createInquiry } from "@/lib/db/inquiries";
import { getSettingsForCopy } from "@/lib/db/settings";
import { sendPartnershipEmails } from "@/lib/email/send";
import { hashIp } from "@/lib/auth/magicLink";
import { verifyTurnstile } from "@/lib/turnstile";
import { ApiError, badRequest, getClientIp, ok, parse, readJson, route, serviceUnavailable } from "@/lib/api/http";
import { partnershipSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** POST /api/partnership — validate, store, notify Nemo, acknowledge the sender. */
export const POST = route(async (req) => {
  const ip = getClientIp(req);
  const body = parse(partnershipSchema, await readJson(req));
  if (body.website) throw badRequest("Please check the highlighted fields", { _form: "Submission rejected" });

  await assertRateLimit("form", ip, body.email);

  const turnstile = await verifyTurnstile(body.turnstileToken, ip);
  if (!turnstile.ok) {
    if (turnstile.reason === "not_configured") throw serviceUnavailable("Spam protection is not configured on this deployment");
    if (turnstile.reason === "unreachable") throw new ApiError(503, "Spam check is unavailable, please try again", "turnstile_unreachable");
    throw badRequest("Please check the highlighted fields", { turnstile: "Please complete the spam check" });
  }

  const row = await createInquiry({
    projectName: body.projectName,
    collectionSize: body.collectionSize,
    intendedUse: body.intendedUse,
    budgetRange: body.budgetRange,
    timeline: body.timeline,
    collectionLink: body.collectionLink || null,
    email: body.email,
    xHandle: body.xHandle ? (body.xHandle.startsWith("@") ? body.xHandle : `@${body.xHandle}`) : null,
    message: body.message || null,
    ipHash: await hashIp(ip).catch(() => null),
    userAgent: (req.headers.get("user-agent") ?? "").slice(0, 300) || null,
  });

  after(async () => {
    const settings = await getSettingsForCopy();
    await sendPartnershipEmails(row, settings).catch((err) => console.error("[partnership] notification failed", err));
  });

  return ok({ ok: true, reference: row.id.slice(0, 8).toUpperCase() });
});
