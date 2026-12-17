/**
 * Which Stripe mode a secret key belongs to.
 *
 * Stripe issues two shapes of secret key:
 *   • `sk_…` — the account's full secret key,
 *   • `rk_…` — a RESTRICTED key that only carries the permissions it was granted.
 *
 * Restricted keys are Stripe's recommendation (a leaked `rk_live_…` cannot move money or change
 * account settings), and the SDK accepts them as drop-in replacements for `sk_…`. Both shapes carry
 * the live/test marker in the same place (`sk_live_`, `sk_test_`, `rk_live_`, `rk_test_`), so the
 * check has to look at the PREFIX FAMILY and the mode — matching only `sk_live` reported a live,
 * money-charging restricted key as TEST, which would have told customers (and the owner) that a
 * real charge was a test.
 *
 * Pure on purpose: no `server-only`, no SDK, no environment access. It is used by the public
 * `/api/config` flag endpoint and by the checkout diagnostics, and it must be trivially testable.
 */
export type StripeMode = "test" | "live";

/** Live-vs-test for any Stripe secret key (`sk_live_…`, `rk_live_…`, or their test equivalents). */
export function stripeKeyMode(key: string | null | undefined): StripeMode {
  return /^(?:sk|rk)_live_/.test(key ?? "") ? "live" : "test";
}
