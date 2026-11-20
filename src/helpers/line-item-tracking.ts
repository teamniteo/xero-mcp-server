import { z } from "zod";
import { LineItemTracking } from "xero-node";

// Tracking on a line item, by name as Xero shows it (e.g. category "Company",
// option "Niteo SI"). Xero resolves the IDs itself. At most two categories per
// line, which is Xero's limit.
export const lineItemTrackingSchema = z
  .array(
    z.object({
      name: z.string().describe("Tracking category name"),
      option: z.string().describe("Tracking option name within that category"),
    }),
  )
  .max(2)
  .optional()
  .describe("Optional tracking for this line: up to two {name, option} pairs");

export type LineItemTrackingInput = { name: string; option: string }[];

export const formatTracking = (tracking?: LineItemTracking[]): string =>
  (tracking ?? [])
    .map((t) => `${t.name ?? t.trackingCategoryID}: ${t.option ?? t.trackingOptionID}`)
    .join(", ");
