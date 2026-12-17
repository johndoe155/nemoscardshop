/**
 * Server start-up hook (Next.js instrumentation).
 *
 * A production deployment used to boot with whatever it happened to have: a missing
 * `SESSION_SECRET` meant admin sign-in failed with a 500 and IP "pseudonyms" were computed with a
 * published development key; a missing `NEXT_PUBLIC_APP_URL` sent buyers to `http://localhost:3000`
 * after they paid; a self-hosted deployment without `TRUSTED_PROXY_HOPS` silently skipped every
 * per-IP rate limit. `checkProductionEnv()` turns those into one start-up failure that names the
 * variable, and reports the integrations that are merely degraded (payments, spam protection, rate
 * limiting, email, cron) so they are visible in the logs and the alert channel from the first
 * request instead of the first incident.
 *
 * Nothing runs during `next build` or outside a production runtime — see `requiresProductionEnv`.
 */
export async function register() {
  // Only the Node.js runtime serves the API; the edge bundle has no secrets to check. The imports
  // are dynamic so this file stays loadable from the edge runtime.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { checkProductionEnv } = await import("@/lib/env");
  const report = checkProductionEnv();
  if (report.fatal.length > 0) {
    throw new Error(
      `[env] Refusing to start: this production deployment is not safely configured.\n- ${report.fatal.join("\n- ")}\n` +
        "See .env.example and README → Deployment."
    );
  }
  if (report.missing.length > 0) {
    console.error(`[env] Production is missing configuration:\n- ${report.missing.join("\n- ")}`);
    const { reportAlert } = await import("@/lib/observability");
    await reportAlert({
      level: "critical",
      title: "production environment is missing configuration",
      detail: report.missing.join("; "),
      context: { missing: report.missing.length },
    });
  }
}
