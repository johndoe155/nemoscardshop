import "server-only";
import { Resend } from "resend";
import { env, hasKeys, requireKeys } from "@/lib/env";
import { sha256Hex } from "@/lib/tokens";

/**
 * Transactional email (Resend). Separate from any marketing tool by design: order updates,
 * receipts, form notifications, double opt-in and magic links all go through here with
 * `EMAIL_FROM` on the verified sending domain (SPF / DKIM / DMARC — see README).
 */

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  headers?: Record<string, string>;
  /**
   * Logical identity of this message (the outbox `dedupe_key`). Passed to Resend as the idempotency
   * key, so re-running a send that may already have gone out returns the original result instead of
   * delivering a second copy. Hashed to fit Resend's 1–256 character limit.
   */
  idempotencyKey?: string;
}

export interface SendEmailResult {
  ok: boolean;
  id?: string;
  skipped?: boolean;
  error?: string;
}

let client: Resend | null = null;

export function isEmailConfigured(): boolean {
  return hasKeys("RESEND_API_KEY");
}

function resend(): Resend {
  if (client) return client;
  const { RESEND_API_KEY } = requireKeys("Resend", "RESEND_API_KEY");
  client = new Resend(RESEND_API_KEY);
  return client;
}

/**
 * Sends one email. Never throws: callers decide whether a failed email should fail their
 * request (it shouldn't — the order row is the source of truth, mail is a side effect).
 * Without an API key (local dev) the message is logged and reported as `skipped`.
 */
export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  const from = env().EMAIL_FROM;
  if (!isEmailConfigured()) {
    console.info(`[email] RESEND_API_KEY not set — skipping "${input.subject}" → ${input.to}`);
    return { ok: true, skipped: true };
  }
  const idempotencyKey = input.idempotencyKey ? await sha256Hex(input.idempotencyKey) : undefined;
  try {
    const { data, error } = await resend().emails.send(
      {
        from,
        to: input.to,
        subject: input.subject,
        html: input.html,
        text: input.text,
        replyTo: input.replyTo,
        headers: input.headers,
      },
      idempotencyKey ? { idempotencyKey } : undefined
    );
    if (error) {
      // A 409 means "this key was already used with a different body" — which can only happen when
      // the first send with that key SUCCEEDED (Resend stores keys for successful sends). That is a
      // delivered message, not a failure, even though the body we just tried to send was rejected.
      if (error.statusCode === 409) {
        console.warn(`[email] idempotency conflict for "${input.subject}" → ${input.to}: already sent under this key`);
        return { ok: true };
      }
      console.error(`[email] send failed → ${input.to}: ${error.message}`);
      return { ok: false, error: error.message };
    }
    return { ok: true, id: data?.id };
  } catch (err) {
    console.error(`[email] send threw → ${input.to}`, err);
    return { ok: false, error: (err as Error).message };
  }
}
