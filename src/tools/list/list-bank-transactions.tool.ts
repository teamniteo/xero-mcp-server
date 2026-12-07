import { z } from "zod";
import { CreateXeroTool } from "../../helpers/create-xero-tool.js";
import { listXeroBankTransactions } from "../../handlers/list-xero-bank-transactions.handler.js";
import { formatLineItem } from "../../helpers/format-line-item.js";

const ListBankTransactionsTool = CreateXeroTool(
  "list-bank-transactions",
  `List bank transactions in Xero, newest first.
  Narrow them by bank account, by contact, or with a Xero where clause, for
  example Date>=DateTime(2026,11,1). A method on an optional field needs a null
  guard first: Contact.Name!=null AND Contact.Name.Contains("Heroku"). The filters
  combine with AND. When a full page comes back, there may be more: call again
  with the next page number and the same filters.`,
  {
    page: z.number(),
    bankAccountId: z.string().optional().describe("Bank account ID (GUID)"),
    contactId: z.string().optional().describe("Contact ID (GUID)"),
    where: z.string().optional().describe("Xero where clause, ANDed with the other filters"),
    pageSize: z.number().int().min(1).max(100).optional().describe("Transactions per page, 10 by default"),
  },
  async ({ bankAccountId, contactId, where, pageSize, page }) => {
    const response = await listXeroBankTransactions(page, { bankAccountId, contactId, where, pageSize });
    if (response.isError) {
      return {
        content: [
          {
            type: "text" as const,
            text: `Error listing bank transactions: ${response.error}`
          }
        ]
      };
    }

    const bankTransactions = response.result;

    return {
      content: [
        {
          type: "text" as const,
          text: `Found ${bankTransactions?.length || 0} bank transactions:`
        },
        ...(bankTransactions?.map((transaction) => ({
          type: "text" as const,
          text: [
            `Type: ${transaction.type ?? "Unknown"}`,
            `Bank Transaction ID: ${transaction.bankTransactionID}`,
            `Bank Account: ${transaction.bankAccount.name} (${transaction.bankAccount.accountID})`,
            transaction.contact
              ? `Contact: ${transaction.contact.name} (${transaction.contact.contactID})`
              : null,
            transaction.reference ? `Reference: ${transaction.reference}` : null,
            transaction.date ? `Date: ${transaction.date}` : null,
            transaction.subTotal ? `Sub Total: ${transaction.subTotal}` : null,
            transaction.totalTax ? `Total Tax: ${transaction.totalTax}` : null,
            transaction.total ? `Total: ${transaction.total}` : null,
            transaction.isReconciled !== undefined ? (`${transaction.isReconciled ? "Reconciled" : "Unreconciled"}`) : null,
            transaction.currencyCode ? `Currency Code: ${transaction.currencyCode}` : null,
            `${transaction.status || "Unknown"}`,
            transaction.lineAmountTypes ? `Line Amount Types: ${transaction.lineAmountTypes}` : undefined,
            transaction.hasAttachments !== undefined
              ? (transaction.hasAttachments ? "Has attachments" : "Does not have attachments")
              : null,
            `Line Items:\n\n${transaction.lineItems?.map(formatLineItem).join("\n\n") ?? ""}`,
          ].filter(Boolean).join("\n")
        })) || [])
      ]
    };
  }
);

export default ListBankTransactionsTool;