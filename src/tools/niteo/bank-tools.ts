import { z } from "zod";
import {
  getXeroBankStatement,
  getXeroBankSummary,
  listXeroBankAccounts,
} from "../../handlers/list-xero-bank-accounts.handler.js";
import { CreateXeroTool } from "../../helpers/create-xero-tool.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const err = (what: string, e: string) => ({
  content: [{ type: "text" as const, text: `Error ${what}: ${e}` }],
});

export const ListBankAccountsTool = CreateXeroTool(
  "list-bank-accounts",
  "List the org's bank accounts: name, code, AccountID, currency, bank account number and status.",
  {},
  async () => {
    const res = await listXeroBankAccounts();
    if (res.isError) return err("listing bank accounts", res.error);
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            res.result.map((a) => ({
              name: a.name,
              code: a.code,
              accountID: a.accountID,
              currency: a.currencyCode,
              bankAccountNumber: a.bankAccountNumber,
              status: a.status,
            })),
            null,
            2,
          ),
        },
      ],
    };
  },
);

export const GetBankSummaryTool = CreateXeroTool(
  "get-bank-summary",
  `Bank Summary report for a period: opening balance, money received, money spent and closing balance per bank account, as booked in Xero (reconciled and unreconciled transactions, not raw statement lines).
  After reconciling, an account's closing balance should equal the bank's closing balance.`,
  { fromDate: date, toDate: date },
  async ({ fromDate, toDate }) => {
    const res = await getXeroBankSummary(fromDate, toDate);
    if (res.isError) return err("getting the bank summary", res.error);
    return { content: [{ type: "text" as const, text: JSON.stringify(res.result.rows, null, 2) }] };
  },
);

export const GetBankStatementTool = CreateXeroTool(
  "get-bank-statement",
  `Experimental: Xero's Bank Statement report for one bank account and period, including imported statement lines and whether each is reconciled. Not every app may have access; the error says so.`,
  { bankAccountId: z.string(), fromDate: date, toDate: date },
  async ({ bankAccountId, fromDate, toDate }) => {
    const res = await getXeroBankStatement(bankAccountId, fromDate, toDate);
    if (res.isError) return err("getting the bank statement", res.error);
    return { content: [{ type: "text" as const, text: JSON.stringify(res.result, null, 2) }] };
  },
);
