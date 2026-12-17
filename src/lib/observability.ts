import "server-only";
import { env, isProduction } from "@/lib/env";

/**
 * Error monitoring + alerting.
 *
 * There is no third-party APM in this stack, so this module is the single funnel every failure
 * path reports through: webhook failures, email delivery failures, refund mismatches, cron
 * failures, rate-limiter outages. It:
 *
 *   1. logs one structured line (JSON) so Vercel's log drains / `vercel logs` can be searched;
 *   2. optionally POSTs to `ALERT_WEBHOOK_URL` (Slack / Discord / Opsgenie style) in production;
 *   3. optionally posts to `SENTRY_DSN` via the Sentry store endpoint when configured.
 *
 * It never throws: monitoring must not be able to break the thing it is monitoring.
 */

export type AlertLevel = "info" | "warning" | "error" | "critical";

export interface AlertInput {
  level: AlertLevel;
  /** Short, stable, greppable title, e.g. "stripe webhook failed". */
  title: string;
  detail?: string;
  /** Structured context — ids, event types, HTTP statuses. Never PII beyond an order number. */
  context?: Record<string, unknown>;
  /** Error instance or unknown throwable. */
  error?: unknown;
}

interface AlertPayload {
  level: AlertLevel;
  title: string;
  detail: string | null;
  context: Record<string, unknown>;
  stack: string | null;
  at: string;
  environment: string;
}

function serialiseError(error: unknown): { message: string | null; stack: string | null } {
  if (!error) return { message: null, stack: null };
  if (error instanceof Error) return { message: error.message, stack: error.stack ?? null };
  try {
    return { message: JSON.stringify(error), stack: null };
  } catch {
    return { message: String(error), stack: null };
  }
}

export async function reportAlert(input: AlertInput): Promise<void> {
  const { message, stack } = serialiseError(input.error);
  const payload: AlertPayload = {
    level: input.level,
    title: input.title,
    detail: input.detail ?? message ?? null,
    context: input.context ?? {},
    stack,
    at: new Date().toISOString(),
    environment: env().NODE_ENV,
  };

  const line = `[alert] ${JSON.stringify(payload)}`;
  if (input.level === "critical" || input.level === "error") console.error(line);
  else if (input.level === "warning") console.warn(line);
  else console.info(line);

  // Development keeps the noise out of Slack.
  if (!isProduction()) return;

  const tasks: Promise<unknown>[] = [];
  const webhookUrl = env().ALERT_WEBHOOK_URL;
  if (webhookUrl) tasks.push(postAlertWebhook(webhookUrl, payload));
  const dsn = env().SENTRY_DSN;
  if (dsn && (input.level === "error" || input.level === "critical")) tasks.push(postToSentry(dsn, payload));

  await Promise.allSettled(tasks);
}

async function postAlertWebhook(url: string, payload: AlertPayload): Promise<void> {
  // Slack incoming webhooks want `text`; Discord wants `content`. Send both keys so either works.
  const text = `${payload.level.toUpperCase()} • ${payload.title}${payload.detail ? ` — ${payload.detail}` : ""}`;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, content: text, alert: payload }),
      signal: AbortSignal.timeout(5_000),
    });
  } catch (err) {
    console.error("[alert] webhook delivery failed", (err as Error).message);
  }
}

/**
 * Minimal Sentry "store" envelope — enough to get the event into an issue stream without pulling in
 * the SDK and its bundle weight. `SENTRY_DSN` shape: https://<key>@<host>/<projectId>
 */
async function postToSentry(dsn: string, payload: AlertPayload): Promise<void> {
  try {
    const parsed = new URL(dsn);
    const projectId = parsed.pathname.replace(/^\//, "");
    const key = parsed.username;
    if (!projectId || !key) return;
    const endpoint = `${parsed.protocol}//${parsed.host}/api/${projectId}/store/`;
    await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${key}, sentry_client=nemo/1.0` },
      body: JSON.stringify({
        event_id: crypto.randomUUID().replace(/-/g, ""),
        timestamp: payload.at,
        platform: "node",
        level: payload.level === "critical" ? "fatal" : payload.level,
        environment: payload.environment,
        logger: "nemo",
        message: `${payload.title}${payload.detail ? `: ${payload.detail}` : ""}`,
        extra: payload.context,
        exception: payload.stack ? { values: [{ type: payload.title, value: payload.detail ?? "", stacktrace: { frames: [] } }] } : undefined,
      }),
      signal: AbortSignal.timeout(5_000),
    });
  } catch (err) {
    console.error("[alert] sentry delivery failed", (err as Error).message);
  }
}
