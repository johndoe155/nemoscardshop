import { describe, expect, it } from "vitest";
import { expandIPv6, isPublicAddress } from "@/lib/safeFetch";

/**
 * SSRF address classification.
 *
 * Every one of these was reachable before: only `::ffff:7f00:1`'s dotted form was recognised, so
 * any IPv6 address that EMBEDS a private IPv4 (mapped, compatible, NAT64, 6to4, Teredo) slipped
 * through and let a customer-supplied NFT media URL hit internal infrastructure.
 */

describe("expandIPv6", () => {
  it("expands compressed and full forms identically", () => {
    expect(expandIPv6("::1")).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(expandIPv6("2001:db8::1")).toEqual([0x2001, 0x0db8, 0, 0, 0, 0, 0, 1]);
    expect(expandIPv6("2606:4700:4700:0:0:0:0:1111")).toEqual([0x2606, 0x4700, 0x4700, 0, 0, 0, 0, 0x1111]);
  });

  it("handles an embedded dotted-quad tail", () => {
    expect(expandIPv6("::ffff:127.0.0.1")).toEqual([0, 0, 0, 0, 0, 0xffff, 0x7f00, 0x0001]);
  });

  it("strips a zone id and brackets", () => {
    expect(expandIPv6("[fe80::1%eth0]")).toEqual([0xfe80, 0, 0, 0, 0, 0, 0, 1]);
  });

  it("rejects malformed input", () => {
    expect(expandIPv6("not-an-ip")).toBeNull();
    expect(expandIPv6("1:2:3:4:5:6:7:8:9")).toBeNull();
    expect(expandIPv6("::1::2")).toBeNull();
  });
});

describe("isPublicAddress — IPv4", () => {
  it.each([
    ["127.0.0.1", false],
    ["127.255.255.254", false],
    ["10.1.2.3", false],
    ["172.16.0.1", false],
    ["172.31.255.255", false],
    ["192.168.1.1", false],
    ["169.254.169.254", false], // AWS/GCP metadata service
    ["100.64.0.1", false], // CGNAT
    ["0.0.0.0", false],
    ["198.18.0.1", false],
    ["192.0.2.5", false], // TEST-NET-1
    ["224.0.0.1", false], // multicast
    ["255.255.255.255", false],
    ["8.8.8.8", true],
    ["1.1.1.1", true],
    ["172.32.0.1", true], // just outside the private range
  ])("%s → public=%s", (address, expected) => {
    expect(isPublicAddress(address)).toBe(expected);
  });
});

describe("isPublicAddress — IPv6", () => {
  it.each([
    ["::", false],
    ["::1", false],
    ["fe80::1", false],
    ["fc00::1", false],
    ["fd12:3456:789a::1", false],
    ["fec0::1", false],
    ["ff02::1", false],
    ["2001:db8::1", false], // documentation range
    ["100::1", false],
    ["2001:0:53aa:64c:0:0:0:1", false], // Teredo
    ["2606:4700:4700::1111", true], // Cloudflare DNS
    ["2a00:1450:4001:80f::200e", true],
  ])("%s → public=%s", (address, expected) => {
    expect(isPublicAddress(address)).toBe(expected);
  });

  it.each([
    ["::ffff:7f00:1", "IPv4-mapped loopback in hex (the documented bypass)"],
    ["::ffff:127.0.0.1", "IPv4-mapped loopback, dotted tail"],
    ["::ffff:a9fe:a9fe", "IPv4-mapped link-local metadata address"],
    ["::127.0.0.1", "IPv4-compatible loopback"],
    ["64:ff9b::7f00:1", "NAT64 well-known prefix → loopback"],
    ["64:ff9b::a9fe:a9fe", "NAT64 → metadata service"],
    ["2002:7f00:1::1", "6to4 embedding loopback"],
    ["2002:c0a8:101::1", "6to4 embedding 192.168.1.1"],
  ])("blocks %s (%s)", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it("still allows a genuine public address that merely looks similar", () => {
    expect(isPublicAddress("::ffff:808:808")).toBe(true); // ::ffff:8.8.8.8
    expect(isPublicAddress("64:ff9b::808:808")).toBe(true); // NAT64 → 8.8.8.8
    expect(isPublicAddress("2002:808:808::1")).toBe(true); // 6to4 → 8.8.8.8
  });

  it("treats unparseable input as unsafe", () => {
    expect(isPublicAddress("fe80::zzzz")).toBe(false);
    expect(isPublicAddress("999.1.1.1")).toBe(false);
  });
});
