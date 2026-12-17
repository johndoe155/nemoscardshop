import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

/**
 * Unit test runner.
 *
 * Scope: the pure logic that decides money, state and access — pricing, the order state machine,
 * webhook/refund idempotency keys, refund caps, CSV escaping, rate-limit keying, SSRF address
 * classification, image dimension parsing, token/URL building. These are the pieces where a silent
 * regression costs money or leaks data, and every one of them is a plain function precisely so it
 * can be tested without a database, Stripe or the network.
 *
 * `server-only` is aliased to an empty module because these modules are server-only by contract but
 * contain no secrets at import time.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    globals: false,
    reporters: "default",
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      include: ["src/lib/**/*.ts"],
    },
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(new URL("./tests/stubs/server-only.ts", import.meta.url)),
    },
  },
});
