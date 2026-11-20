import { z } from "zod";
import { lineItemTrackingSchema } from "./line-item-tracking.js";

// One definition of a spend/receive money line, shared by the create and
// update tools and their handlers.
export const bankTransactionLineItemSchema = z.object({
  lineItemID: z
    .string()
    .optional()
    .describe("Update only: the existing line's ID from list-bank-transactions. Keeps that line's tracking when tracking is left out."),
  description: z.string(),
  quantity: z.number(),
  unitAmount: z.number(),
  accountCode: z.string(),
  taxType: z.string(),
  tracking: lineItemTrackingSchema,
});

export type BankTransactionLineItem = z.infer<typeof bankTransactionLineItemSchema>;

export type BankTransactionType = "RECEIVE" | "SPEND";
