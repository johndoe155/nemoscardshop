import { describe, expect, it } from "vitest";
import { signShippoPayload, secretsMatch, verifyShippoSignature } from "@/lib/shipping/webhookAuth";

/**
 * Shippo's documented HMAC scheme: `Shippo-Auth-Signature: t=<unix>,v1=<hex>` where v1 is
 * HMAC-SHA256(secret, `${t}.${rawBody}`).
 *
 * The first case is the published test vector (secret `shippo-test-hmac-secret`, t=1688493073), so a
 * regression in the signed-string construction fails loudly instead of silently rejecting every
 * delivery once HMAC is enabled.
 */
const BODY = '{"event":"track_updated","test":true,"data":{"tracking_number":"9205590164917312751089","tracking_status":{"status":"DELIVERED"}}}';
const SECRET = "shippo-test-hmac-secret";
const T = 1688493073;

describe("Shippo webhook signature", () => {
  it("reproduces Shippo's published test vector", () => {
    expect(signShippoPayload(SECRET, T, BODY)).toBe("7c2fcfba50123f6624f91c84e6da7d75b62493754fea74f8ebefbc6f6f1a932f");
    expect(verifyShippoSignature(BODY, `t=${T},v1=7c2fcfba50123f6624f91c84e6da7d75b62493754fea74f8ebefbc6f6f1a932f`, SECRET, { nowSeconds: T })).toBe(true);
  });

  it("accepts a freshly signed payload regardless of case and spacing", () => {
    const sig = signShippoPayload(SECRET, T, BODY).toUpperCase();
    expect(verifyShippoSignature(BODY, ` v1=${sig} , t=${T} `, SECRET, { nowSeconds: T })).toBe(true);
  });

  it("rejects a body that was edited after signing", () => {
    const sig = signShippoPayload(SECRET, T, BODY);
    const forged = BODY.replace("DELIVERED", "PRE_TRANSIT");
    expect(verifyShippoSignature(forged, `t=${T},v1=${sig}`, SECRET, { nowSeconds: T })).toBe(false);
  });

  it("rejects a timestamp that was swapped, and one outside the replay window", () => {
    const sig = signShippoPayload(SECRET, T, BODY);
    expect(verifyShippoSignature(BODY, `t=${T + 1},v1=${sig}`, SECRET, { nowSeconds: T + 1 })).toBe(false);
    expect(verifyShippoSignature(BODY, `t=${T},v1=${sig}`, SECRET, { nowSeconds: T + 601 })).toBe(false);
    expect(verifyShippoSignature(BODY, `t=${T},v1=${sig}`, SECRET, { nowSeconds: T - 601 })).toBe(false);
    expect(verifyShippoSignature(BODY, `t=${T},v1=${sig}`, SECRET, { nowSeconds: T + 600 })).toBe(true);
  });

  it("can be used without a replay window", () => {
    const sig = signShippoPayload(SECRET, T, BODY);
    expect(verifyShippoSignature(BODY, `t=${T},v1=${sig}`, SECRET, { nowSeconds: T + 86_400, toleranceSeconds: 0 })).toBe(true);
  });

  it("rejects missing, malformed and wrong-secret headers", () => {
    const sig = signShippoPayload(SECRET, T, BODY);
    for (const header of [null, undefined, "", "sha256=" + sig, `t=${T}`, `v1=${sig}`, `t=abc,v1=${sig}`, `t=${T},v1=${sig.slice(2)}`]) {
      expect(verifyShippoSignature(BODY, header, SECRET, { nowSeconds: T })).toBe(false);
    }
    expect(verifyShippoSignature(BODY, `t=${T},v1=${sig}`, "another-secret", { nowSeconds: T })).toBe(false);
    expect(verifyShippoSignature(BODY, `t=${T},v1=${sig}`, "", { nowSeconds: T })).toBe(false);
  });
});

describe("shared-secret comparison", () => {
  it("matches only the exact secret", () => {
    expect(secretsMatch("abc123", "abc123")).toBe(true);
    expect(secretsMatch("abc124", "abc123")).toBe(false);
    expect(secretsMatch("abc12", "abc123")).toBe(false);
    expect(secretsMatch("", "abc123")).toBe(false);
    expect(secretsMatch("abc123", undefined)).toBe(false);
    expect(secretsMatch(null, "abc123")).toBe(false);
  });
});
