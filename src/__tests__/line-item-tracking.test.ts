import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const getTrackingCategories = vi.fn();
vi.mock("../clients/xero-client.js", () => ({
  xeroClient: { tenantId: "t", accountingApi: { getTrackingCategories } },
}));

const { formatLineItem } = await import("../helpers/format-line-item.js");
const { carryOverTracking, formatTracking, lineItemTrackingSchema, resolveLineItemTracking, trackingSignature } =
  await import("../helpers/line-item-tracking.js");

const categories = [
  {
    trackingCategoryID: "cat-company",
    name: "Company",
    status: "ACTIVE",
    options: [
      { trackingOptionID: "opt-si", name: "Niteo SI", status: "ACTIVE" },
      { trackingOptionID: "opt-old", name: "Old Co", status: "ARCHIVED" },
    ],
  },
];

describe("line item tracking", () => {
  afterEach(() => vi.clearAllMocks());

  it("prints tracking as 'category: option', one pair per '; '", () => {
    const text = formatLineItem({
      lineItemID: "li-1",
      description: "Akontacija dohodnine - dm",
      tracking: [
        { name: "Company", option: "Niteo SI" },
        { trackingCategoryID: "c-1", trackingOptionID: "o-1" },
      ],
    } as never);
    expect(text).toContain("Line Item ID: li-1");
    expect(text).toContain("Tracking: Company: Niteo SI; c-1: o-1");
    expect(text).not.toContain("[object Object]");
    expect(formatTracking(undefined)).toBe("");
  });

  it("flags a tracking entry without an option instead of printing 'undefined'", () => {
    expect(formatTracking([{ trackingCategoryID: "c-1" }])).toBe("c-1: (option missing)");
  });

  it("accepts up to two distinct, non-empty {name, option} pairs", () => {
    const schema = z.object({ tracking: lineItemTrackingSchema });
    expect(schema.parse({}).tracking).toBeUndefined();
    expect(schema.parse({ tracking: [{ name: "Company", option: "Niteo SI" }] }).tracking).toHaveLength(1);
    expect(() => schema.parse({ tracking: [{ name: "Company" }] })).toThrow();
    expect(() => schema.parse({ tracking: [{ name: " ", option: "" }] })).toThrow();
    expect(() =>
      schema.parse({ tracking: [{ name: "Company", option: "A" }, { name: "company ", option: "B" }] }),
    ).toThrow("only once");
    const three = Array.from({ length: 3 }, (_, i) => ({ name: `c${i}`, option: "o" }));
    expect(() => schema.parse({ tracking: three })).toThrow();
  });

  it("resolves names to the org's active category and option IDs", async () => {
    getTrackingCategories.mockResolvedValue({ body: { trackingCategories: categories } });
    const [line] = await resolveLineItemTracking([{ tracking: [{ name: "company", option: "niteo si " }] }]);
    expect(line.tracking).toEqual([
      { trackingCategoryID: "cat-company", trackingOptionID: "opt-si", name: "Company", option: "Niteo SI" },
    ]);
  });

  it("refuses unknown categories and unknown or archived options", async () => {
    getTrackingCategories.mockResolvedValue({ body: { trackingCategories: categories } });
    await expect(resolveLineItemTracking([{ tracking: [{ name: "Region", option: "EU" }] }])).rejects.toThrow(
      'Unknown tracking category "Region"',
    );
    await expect(resolveLineItemTracking([{ tracking: [{ name: "Company", option: "Old Co" }] }])).rejects.toThrow(
      'Unknown tracking option "Old Co" in "Company". Active options: Niteo SI',
    );
  });

  it("does not call Xero when no line has tracking", async () => {
    const lines = [{ tracking: [] }, {}];
    expect(await resolveLineItemTracking(lines)).toBe(lines);
    expect(getTrackingCategories).not.toHaveBeenCalled();
  });

  it("builds an order-independent tracking signature", () => {
    expect(
      trackingSignature([
        { tracking: [{ name: "Region", option: "EU" }] },
        { tracking: [{ name: "Company", option: "Niteo SI" }] },
      ]),
    ).toBe("company=niteo si|region=eu");
    expect(trackingSignature([{}])).toBe("");
  });

  describe("carryOverTracking on update", () => {
    const existing = [{ lineItemID: "li-1", tracking: [{ name: "Company", option: "Niteo SI" }] }];

    it("keeps an existing line's tracking when tracking is left out", () => {
      const lines: { lineItemID: string; tracking?: never[] }[] = [{ lineItemID: "li-1" }];
      expect(carryOverTracking(lines, existing)[0].tracking).toEqual(existing[0].tracking);
    });

    it("lets tracking: [] remove tracking and explicit tracking replace it", () => {
      expect(carryOverTracking([{ lineItemID: "li-1", tracking: [] }], existing)[0].tracking).toEqual([]);
      const t = [{ name: "Company", option: "Other" }];
      expect(carryOverTracking([{ tracking: t }], existing)[0].tracking).toBe(t);
    });

    it("refuses a line that would silently drop tracking", () => {
      expect(() => carryOverTracking([{}], existing)).toThrow("has no lineItemID and no tracking");
      expect(() => carryOverTracking([{ lineItemID: "nope" }], existing)).toThrow("not on this bank transaction");
    });

    it("passes lines through when the transaction has no tracking", () => {
      expect(carryOverTracking([{}], [{ lineItemID: "li-1" }])).toEqual([{}]);
    });
  });
});
