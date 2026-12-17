import { describe, expect, it } from "vitest";
import { displayPath, editDistance, suggestFor } from "@/lib/notFound";

describe("suggestFor", () => {
  it("maps names people actually guess", () => {
    expect(suggestFor("/store")?.href).toBe("/shop");
    expect(suggestFor("/tracking")?.href).toBe("/#status");
    expect(suggestFor("/returns")?.href).toBe("/shipping-returns");
    expect(suggestFor("/support")?.href).toBe("/contact");
    expect(suggestFor("/ip")?.href).toBe("/ip-policy");
  });
  it("catches a slip of the finger", () => {
    expect(suggestFor("/contcat")?.href).toBe("/contact");
    expect(suggestFor("/shpo")?.href).toBe("/shop");
    expect(suggestFor("/privcay")?.href).toBe("/privacy");
  });
  it("looks at the first segment only, ignores query and hash, and shrugs at nonsense", () => {
    expect(suggestFor("/shop/anything/else?x=1")?.href).toBe("/shop");
    expect(suggestFor("/zzzzzzzz")).toBeNull();
    expect(suggestFor("/")).toBeNull();
    expect(suggestFor(`/${"a".repeat(80)}`)).toBeNull();
  });
});

describe("editDistance", () => {
  it("counts single edits", () => {
    expect(editDistance("shop", "shop")).toBe(0);
    expect(editDistance("shop", "shp")).toBe(1);
    expect(editDistance("shop", "stop")).toBe(1);
    expect(editDistance("shop", "shpo")).toBe(1);
  });
});

describe("displayPath", () => {
  it("decodes, strips control characters and trims to a line of copy", () => {
    expect(displayPath("/a%20b")).toBe("/a b");
    expect(displayPath("/bad%E0%A4%A")).toBe("/bad%E0%A4%A");
    expect(displayPath("/x\u0000y")).toBe("/xy");
    expect(displayPath("")).toBe("/");
    expect(displayPath(`/${"a".repeat(60)}`)).toHaveLength(40);
    expect(displayPath(`/${"a".repeat(60)}`).endsWith("…")).toBe(true);
  });
});
