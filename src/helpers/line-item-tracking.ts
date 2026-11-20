import { z } from "zod";
import { LineItem, LineItemTracking, TrackingCategory, TrackingOption } from "xero-node";
import { xeroClient } from "../clients/xero-client.js";
import { getClientHeaders } from "./get-client-headers.js";

const key = (s: string) => s.trim().toLowerCase();

// Tracking on a line item, by name as Xero shows it (e.g. category "Company",
// option "Niteo SI"). Names are checked against the org's active tracking
// categories and sent with their IDs (resolveLineItemTracking). At most two
// categories per line, which is Xero's limit.
export const lineItemTrackingSchema = z
  .array(
    z.object({
      name: z.string().trim().min(1).describe("Tracking category name, from list-tracking-categories"),
      option: z.string().trim().min(1).describe("Tracking option name within that category, from list-tracking-categories"),
    }),
  )
  .max(2)
  .refine((t) => new Set(t.map((x) => key(x.name))).size === t.length, {
    message: "Each tracking category can appear only once per line",
  })
  .optional()
  .describe(
    "Optional tracking for this line: up to two {name, option} pairs, one per category. Names must match an active category and option in list-tracking-categories.",
  );

export type LineItemTrackingInput = z.infer<typeof lineItemTrackingSchema>;

type WithTracking = { tracking?: LineItemTracking[] };

async function activeTrackingCategories(): Promise<TrackingCategory[]> {
  const res = await xeroClient.accountingApi.getTrackingCategories(
    xeroClient.tenantId,
    undefined, // where
    undefined, // order
    false, // includeArchived
    getClientHeaders(),
  );
  return (res.body.trackingCategories ?? []).filter(
    (c) => c.status === undefined || c.status === TrackingCategory.StatusEnum.ACTIVE,
  );
}

// Replace every {name, option} with the org's category and option, by ID.
// Unknown or archived names are refused here, before anything is sent, so
// Xero never gets the chance to drop the tracking or create a new option.
export async function resolveLineItemTracking<T extends WithTracking>(lines: T[]): Promise<T[]> {
  if (!lines.some((l) => l.tracking?.length)) return lines;
  const categories = await activeTrackingCategories();
  return lines.map((line) => {
    if (!line.tracking?.length) return line;
    const tracking = line.tracking.map((t): LineItemTracking => {
      const category = categories.find((c) => key(c.name ?? "") === key(t.name ?? ""));
      if (!category) {
        const known = categories.map((c) => c.name).join(", ") || "none";
        throw new Error(`Unknown tracking category "${t.name}". Active categories: ${known}`);
      }
      const options = (category.options ?? []).filter(
        (o) => o.status === undefined || o.status === TrackingOption.StatusEnum.ACTIVE,
      );
      const option = options.find((o) => key(o.name ?? "") === key(t.option ?? ""));
      if (!option) {
        const known = options.map((o) => o.name).join(", ") || "none";
        throw new Error(`Unknown tracking option "${t.option}" in "${category.name}". Active options: ${known}`);
      }
      return {
        trackingCategoryID: category.trackingCategoryID,
        trackingOptionID: option.trackingOptionID,
        name: category.name,
        option: option.name,
      };
    });
    return { ...line, tracking };
  });
}

// One string per transaction for comparing tracking, independent of line and
// pair order: "company=niteo si|region=eu".
export function trackingSignature(lines: WithTracking[]): string {
  return [
    ...new Set(lines.flatMap((l) => (l.tracking ?? []).map((t) => `${key(t.name ?? "")}=${key(t.option ?? "")}`))),
  ]
    .sort()
    .join("|");
}

export const formatTracking = (tracking?: LineItemTracking[]): string =>
  (tracking ?? [])
    .map((t) => {
      const category = t.name ?? t.trackingCategoryID ?? "(category missing)";
      const option = t.option ?? t.trackingOptionID ?? "(option missing)";
      return `${category}: ${option}`;
    })
    .join("; ");

// update-bank-transaction replaces all line items. A supplied line that names
// an existing lineItemID but leaves tracking out keeps that line's tracking. A
// line without lineItemID and without tracking would silently drop tracking
// the transaction has today, so it is refused; tracking: [] removes it.
export function carryOverTracking<T extends WithTracking & { lineItemID?: string }>(
  lines: T[],
  existing: LineItem[] | undefined,
): T[] {
  const existingLines = existing ?? [];
  const hasTracking = existingLines.some((l) => l.tracking?.length);
  return lines.map((line, i) => {
    if (line.tracking !== undefined) return line;
    if (line.lineItemID) {
      const match = existingLines.find((l) => l.lineItemID === line.lineItemID);
      if (!match) throw new Error(`Line item ${line.lineItemID} is not on this bank transaction`);
      return { ...line, tracking: match.tracking ?? [] };
    }
    if (hasTracking) {
      throw new Error(
        `Line ${i + 1} has no lineItemID and no tracking, and this transaction has tracking. Pass the lineItemID from list-bank-transactions to keep it, the tracking to set, or tracking: [] to remove it.`,
      );
    }
    return line;
  });
}
