import { describe, expect, it } from "vitest";
import { z } from "zod";
import { formatLineItem } from "../helpers/format-line-item.js";
import { formatTracking, lineItemTrackingSchema } from "../helpers/line-item-tracking.js";

describe("line item tracking", () => {
  it("prints tracking as 'category: option' instead of [object Object]", () => {
    const text = formatLineItem({
      description: "Akontacija dohodnine - dm",
      tracking: [
        { name: "Company", option: "Niteo SI" },
        { trackingCategoryID: "c-1", trackingOptionID: "o-1" },
      ],
    } as never);
    expect(text).toContain("Tracking: Company: Niteo SI, c-1: o-1");
    expect(text).not.toContain("[object Object]");
    expect(formatTracking(undefined)).toBe("");
  });

  it("accepts up to two {name, option} pairs and nothing else", () => {
    const schema = z.object({ tracking: lineItemTrackingSchema });
    expect(schema.parse({}).tracking).toBeUndefined();
    expect(schema.parse({ tracking: [{ name: "Company", option: "Niteo SI" }] }).tracking).toHaveLength(1);
    expect(() => schema.parse({ tracking: [{ name: "Company" }] })).toThrow();
    const three = Array.from({ length: 3 }, (_, i) => ({ name: `c${i}`, option: "o" }));
    expect(() => schema.parse({ tracking: three })).toThrow();
  });
});
