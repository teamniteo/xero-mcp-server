import { LineItem } from "xero-node";
import { formatTracking } from "./line-item-tracking.js";

export const formatLineItem = (lineItem: LineItem): string => {
  return [
    `Line Item ID: ${lineItem.lineItemID}`,
    `Item ID: ${lineItem.item}`,
    `Item Code: ${lineItem.itemCode}`,
    `Description: ${lineItem.description}`,
    `Quantity: ${lineItem.quantity}`,
    `Unit Amount: ${lineItem.unitAmount}`,
    `Account Code: ${lineItem.accountCode}`,
    `Tax Type: ${lineItem.taxType}`,
    `Tracking: ${formatTracking(lineItem.tracking)}`,
    `Line Amount: ${lineItem.lineAmount}`,
  ].join("\n");
};
