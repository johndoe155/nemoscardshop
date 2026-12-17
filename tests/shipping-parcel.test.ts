import { describe, expect, it } from "vitest";
import { customsDeclarationFor, parcelPlan, ShippingError } from "@/lib/shipping/shippo";

/**
 * Parcel weight/dimensions and the customs declaration for a multi-piece order.
 *
 * The template in `.env.example` describes ONE slab (10 × 8 × 2 in, 1.2 lb). Every order used to be
 * rated, labelled and declared with that template regardless of quantity, and the customs line sent
 * the PER-UNIT value next to the full quantity — so a 3-slab order worth $300 was declared as $100
 * and 1.2 lb. Shippo's contract is that `net_weight` and `value_amount` are LINE TOTALS
 * ("quantity * weight per item", "quantity * value per item"), so both are asserted here.
 *
 * The defaults are used deliberately: `SHIPPO_PARCEL_*` are unset under Vitest.
 */

const order = (subtotalCents: number) => ({
  ship_to: { line1: "1 Main St", city: "Austin", postal: "78701", country: "US" },
  customer_name: "Buyer",
  subtotal_cents: subtotalCents,
  currency: "usd",
  country: "US",
});

describe("parcel plan", () => {
  it("keeps the template for a single slab", () => {
    const plan = parcelPlan(1);
    expect(plan.parcelCount).toBe(1);
    expect(plan.parcels[0]).toMatchObject({ length: "10", width: "8", height: "2", weight: "1.2", distance_unit: "in", mass_unit: "lb" });
    expect(plan.totalWeightLb).toBe(1.2);
  });

  it("scales weight and height with the quantity", () => {
    const plan = parcelPlan(3);
    expect(plan.parcelCount).toBe(1);
    expect(plan.parcels[0].weight).toBe("3.6");
    expect(plan.parcels[0].height).toBe("6");
    expect(plan.totalWeightLb).toBe(3.6);
  });

  it("splits into evenly filled parcels once a box is full", () => {
    // 9 slabs fit in one box (18 in tall, 10.8 lb); the tenth starts a second one.
    expect(parcelPlan(9).parcelCount).toBe(1);
    const ten = parcelPlan(10);
    expect(ten.parcelCount).toBe(2);
    expect(ten.parcels.map((p) => p.weight)).toEqual(["6", "6"]);
    expect(ten.totalWeightLb).toBe(12);

    // The remainder is spread, never left as a nearly empty box.
    const eleven = parcelPlan(11);
    expect(eleven.parcels.map((p) => p.weight)).toEqual(["7.2", "6"]);
  });

  it("never declares more than the parcel caps allow", () => {
    const plan = parcelPlan(90);
    expect(plan.parcelCount).toBe(10);
    for (const parcel of plan.parcels) {
      expect(Number(parcel.weight)).toBeLessThanOrEqual(25);
      expect(Number(parcel.height)).toBeLessThanOrEqual(18);
    }
  });

  it("refuses an order that cannot be labelled automatically", () => {
    expect(() => parcelPlan(91)).toThrow(ShippingError);
    try {
      parcelPlan(500);
      throw new Error("expected a ShippingError");
    } catch (err) {
      expect(err).toBeInstanceOf(ShippingError);
      expect((err as ShippingError).status).toBe(409);
      expect((err as ShippingError).message).toContain("500 pieces");
    }
  });

  it("treats junk quantities as one slab", () => {
    expect(parcelPlan(0).parcelCount).toBe(1);
    expect(parcelPlan(Number.NaN).parcels[0].weight).toBe("1.2");
    expect(parcelPlan(2.9).totalWeightLb).toBe(2.4);
  });
});

describe("customs declaration", () => {
  it("declares the line totals, not the per-unit figures", () => {
    const declaration = customsDeclarationFor(order(30_000), 3);
    expect(declaration.items).toHaveLength(1);
    expect(declaration.items[0]).toMatchObject({
      quantity: 3,
      netWeight: "3.6", // quantity × 1.2 lb
      valueAmount: "300.00", // the goods total, not $100 each
      valueCurrency: "usd",
      tariffNumber: "491191",
    });
    expect(declaration.non_delivery_option).toBe("RETURN");
  });

  it("uses the whole shipment's weight across several parcels", () => {
    expect(customsDeclarationFor(order(50_000), 10).items[0]).toMatchObject({ quantity: 10, netWeight: "12", valueAmount: "500.00" });
  });

  it("never declares a value below one unit of currency", () => {
    expect(customsDeclarationFor(order(0), 1).items[0].valueAmount).toBe("1.00");
    expect(customsDeclarationFor(order(1), 1).items[0].valueAmount).toBe("1.00");
  });
});
